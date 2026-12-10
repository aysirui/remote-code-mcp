import { randomUUID } from 'node:crypto'

import { Injectable, Logger, Optional } from '@nestjs/common'

import { and, eq, inArray } from 'drizzle-orm'
import type { z } from 'zod'

import type { McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import { hash } from '../../common/security'
import { devices, workspaces } from '../../infrastructure/database/schema'
import { Store } from '../../infrastructure/database/store'
import { ApprovalChannelService, type ApprovalRecipient } from '../device/approval-channel.service'
import { DeviceHub } from '../device/device-hub'
import { DeviceRpcError } from '../device/device-rpc-pending'

type TaskReport = z.output<(typeof McpToolInputs)['task.report_result']>
type TaskReportResult = z.output<(typeof McpToolOutputs)['task.report_result']>
type Delivery = TaskReportResult['deliveries'][number]

/** 单实例内短期防重、限频；不持久化报告正文，不承诺跨实例可靠投递。 */
const WINDOW_MS = 5 * 60_000
const MAX_PER_USER = 10
const MAX_REPORTS = 2000
const DELIVERY_TIMEOUT_MS = 8000
const MAX_BODY_LENGTH = 2600

/** 清理不可见控制字符及方向控制字符，使用单行纯文本展示客户端提供的字段。 */
function clean(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim()
}

/** 格式化最终报告；过长报告明确拒绝而非静默截断验收项。 */
function render(report: TaskReport, names: string[]) {
  const status = {
    success: '已完成',
    partial: '部分完成',
    failed: '失败',
    cancelled: '已中止',
  }[report.status]
  const checks = report.checks ?? []
  const labels = { passed: '通过', failed: '未通过', skipped: '未执行' }
  const body = [
    `任务：${clean(report.title)}`,
    `工作区：${names.map(clean).join('、')}`,
    `任务状态：${status}`,
    `结果摘要：${clean(report.summary)}`,
    ...(report.completed?.length
      ? ['完成事项：', ...report.completed.map((item) => '- ' + clean(item))]
      : []),
    ...(checks.length
      ? [
          `最终验收：${checks.filter((item) => item.status === 'passed').length} 项通过，${checks.filter((item) => item.status === 'failed').length} 项未通过，${checks.filter((item) => item.status === 'skipped').length} 项未执行`,
          ...checks.map(
            (item) =>
              `- [${labels[item.status]}] ${clean(item.name)}${item.detail ? '：' + clean(item.detail) : ''}`,
          ),
        ]
      : []),
    ...(report.issues?.length
      ? ['遗留问题及注意事项：', ...report.issues.map((item) => '- ' + clean(item))]
      : []),
    '结果由 AI 客户端提交，非 Server 独立核验。',
  ].join('\n')
  if (body.length > MAX_BODY_LENGTH) throw new DeviceRpcError('TASK_REPORT_TOO_LONG')
  return {
    title: 'RCM 任务结果通知',
    body,
    nativeBody: clean(`任务状态：${status} · ${report.title} · ${report.summary}`).slice(0, 500),
  }
}

/** 缓存仅保留身份、指纹、有效期及投递状态；并发相同报告共享投递。 */
interface RecentReport {
  userId: string
  expiresAt: number
  result: Promise<TaskReportResult>
}

@Injectable()
export class TaskResultService {
  private readonly logger = new Logger(TaskResultService.name)
  private readonly reports = new Map<string, RecentReport>()

  constructor(
    private readonly store: Store,
    private readonly channels: ApprovalChannelService,
    @Optional() private readonly hub?: DeviceHub,
  ) {}

  /** 只核对有效工作区归属及设备登记状态，不读取命令策略或设备连接状态。 */
  async report(userId: string, clientId: string, report: TaskReport): Promise<TaskReportResult> {
    const ids = [...new Set(report.workspaceIds)].sort()
    const rows = await this.store.db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        device: devices.name,
        deviceId: devices.id,
      })
      .from(workspaces)
      .innerJoin(
        devices,
        and(
          eq(workspaces.deviceId, devices.id),
          eq(devices.userId, userId),
          eq(devices.status, 'active'),
        ),
      )
      .where(
        and(
          eq(workspaces.userId, userId),
          eq(workspaces.localEnabled, true),
          inArray(workspaces.id, ids),
        ),
      )
    if (rows.length !== ids.length) throw new DeviceRpcError('WORKSPACE_NOT_FOUND')
    const { title, body, nativeBody } = render(
      report,
      ids.map((id) => {
        const row = rows.find((item) => item.id === id)!
        return row.name + '（' + row.device + '）'
      }),
    )
    const key = hash(JSON.stringify([userId, clientId, ids, title, body]))
    const now = Date.now()
    for (const [id, value] of this.reports) {
      if (value.expiresAt <= now) this.reports.delete(id)
    }
    const previous = this.reports.get(key)
    if (previous) return { ...(await previous.result), status: 'duplicate' }
    // 满额时拒绝而不是淘汰仍有效的去重记录，防止消息轰炸。
    if (
      this.reports.size >= MAX_REPORTS ||
      [...this.reports.values()].filter((item) => item.userId === userId).length >= MAX_PER_USER
    )
      throw new DeviceRpcError('TASK_REPORT_RATE_LIMITED')

    const reportId = randomUUID()
    const result = this.deliver(
      userId,
      reportId,
      title,
      body,
      [...new Set(rows.map((row) => row.deviceId).filter(Boolean))],
      nativeBody,
    )
    this.reports.set(key, { userId, expiresAt: now + WINDOW_MS, result })
    try {
      const outcome = await result
      // 没有收件人时未发生投递，允许绑定渠道后重新报告。
      if (outcome.status === 'no_recipients') this.reports.delete(key)
      return outcome
    } catch (error) {
      this.reports.delete(key)
      throw error
    }
  }

  /** 等待每个渠道的实际响应，超时不自动重试，以免重复发送已被平台接收的报告。 */
  private async deliver(
    userId: string,
    reportId: string,
    title: string,
    body: string,
    deviceIds: string[],
    nativeBody: string,
  ): Promise<TaskReportResult> {
    const recipients = await this.channels.recipients(userId)
    const deliveries = (
      await Promise.all([
        ...recipients.map((recipient) => this.send(recipient, reportId, title, body)),
        ...deviceIds.map((id) => this.hub?.notifications.task(id, title, nativeBody)),
      ])
    ).filter((delivery): delivery is Delivery => delivery !== undefined)
    if (!deliveries.length) return { reportId, status: 'no_recipients', deliveries: [] }
    const sent = deliveries.filter((item) => item.status === 'sent').length
    return {
      reportId,
      status: sent === deliveries.length ? 'sent' : sent ? 'partial' : 'failed',
      deliveries,
    }
  }

  /** 仅记录报告编号、渠道与稳定状态，不记录报告正文或平台异常正文。 */
  private async send(
    recipient: ApprovalRecipient,
    reportId: string,
    title: string,
    body: string,
  ): Promise<Delivery> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const channel = recipient.channel
    try {
      const result = await Promise.race<Delivery>([
        this.channels
          .notifyTaskResult(recipient, title, body)
          .then(
            (status) =>
              ({
                channel,
                status: status ? 'sent' : 'failed',
                ...(status ? {} : { errorCode: 'CHANNEL_UNAVAILABLE' }),
              }) as Delivery,
          )
          .catch(() => ({ channel, status: 'unknown', errorCode: 'DELIVERY_UNCONFIRMED' })),
        new Promise<Delivery>((resolve) => {
          timer = setTimeout(
            () => resolve({ channel, status: 'unknown', errorCode: 'DELIVERY_TIMEOUT' }),
            DELIVERY_TIMEOUT_MS,
          )
        }),
      ])
      this.logger.log({
        event: 'task.report_delivery',
        reportId,
        channel,
        status: result.status,
        errorCode: result.errorCode,
      })
      return result
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
