import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import * as esm from '@rcm/protocol'
import * as operationMetadata from '@rcm/protocol/operations'

const require = createRequire(import.meta.url)
const cjs = require('@rcm/protocol')

test('CJS 和 ESM 公共入口导出同一份操作契约及元数据', () => {
  assert.match(require.resolve('@rcm/protocol'), /index\.cjs$/)
  assert.match(import.meta.resolve('@rcm/protocol'), /index\.mjs$/)
  assert.deepEqual(Object.keys(cjs).sort(), Object.keys(esm).sort())
  assert.deepEqual(cjs.Operations, esm.Operations)
  assert.deepEqual(cjs.OperationDefinitions, esm.OperationDefinitions)
  assert.deepEqual(cjs.operationPolicyKey, esm.operationPolicyKey)
  for (const protocol of [cjs, esm]) {
    assert.equal(protocol.Operations.length, 25)
    assert.equal(Object.keys(protocol.McpToolDefinitions).length, 29)
    assert.deepEqual(Object.keys(protocol.ToolInputs).sort(), [...protocol.Operations].sort())
    assert.deepEqual(Object.keys(protocol.ToolOutputs).sort(), [...protocol.Operations].sort())
    assert.equal(protocol.operationLabel('git_branch_list'), '查看分支列表')
    assert.equal(protocol.isOperation('git.branch_create'), false)
    assert.equal(protocol.operationPolicyKey['git.config_list'], 'gitRead')
    assert.deepEqual(protocol.operationPolicyKeys('file.copy'), ['fileWrite', 'fileRead'])
    assert.deepEqual(protocol.operationPolicyKeys('command.run'), [
      'command',
      'fileRead',
      'fileWrite',
      'gitRead',
      'gitWrite',
    ])
    assert.deepEqual(protocol.operationPolicyKeys('command.list'), ['command'])
    const allowed = {
      fileRead: 'allow',
      fileWrite: 'allow',
      gitRead: 'allow',
      gitWrite: 'allow',
      command: 'allow',
    }
    for (const key of Object.keys(allowed)) {
      assert.equal(
        protocol.effectiveOperationPolicy({ ...allowed, [key]: 'deny' }, 'command.run'),
        'deny',
      )
      assert.equal(
        protocol.effectiveOperationPolicy({ ...allowed, [key]: 'approval' }, 'command.run'),
        'approval',
      )
    }
    assert.equal(protocol.effectiveOperationPolicy(allowed, 'command.run'), 'allow')
    assert.equal(
      protocol.effectiveOperationPolicy({ fileRead: 'deny', fileWrite: 'allow' }, 'file.copy'),
      'deny',
    )
    assert.equal(
      protocol.effectiveOperationPolicy({ fileRead: 'approval', fileWrite: 'allow' }, 'file.copy'),
      'approval',
    )
    assert.equal(
      protocol.effectiveOperationPolicy({ fileRead: 'allow', fileWrite: 'allow' }, 'file.copy'),
      'allow',
    )
    assert.equal(protocol.ToolInputs['git.config_list'].safeParse({ file: 'other' }).success, false)
    assert.deepEqual(protocol.ToolInputs['git.ls_files'].parse({ patterns: ['*.png'] }), {
      path: '.',
      patterns: ['*.png'],
      mode: 'tracked',
      limit: 200,
    })
    assert.equal(
      protocol.ToolInputs['git.push'].safeParse({
        remote: 'https://example.invalid',
        branch: 'main',
      }).success,
      false,
    )
    assert.equal(
      protocol.ToolInputs['file.write'].safeParse({ path: 'test.txt', content: 'text' }).success,
      true,
    )
  }
})

test('操作元数据子路径支持两种模块格式且不暴露 Schema 构建入口', () => {
  const metadataCjs = require('@rcm/protocol/operations')
  assert.match(require.resolve('@rcm/protocol/operations'), /operations\.cjs$/)
  assert.match(import.meta.resolve('@rcm/protocol/operations'), /operations\.mjs$/)
  assert.deepEqual(metadataCjs.OperationDefinitions, esm.OperationDefinitions)
  assert.deepEqual(operationMetadata.OperationDefinitions, esm.OperationDefinitions)
  assert.equal(
    operationMetadata.operationLabel('git_branch_list'),
    esm.operationLabel('git_branch_list'),
  )
  assert.equal('ToolInputs' in operationMetadata, false)
})
