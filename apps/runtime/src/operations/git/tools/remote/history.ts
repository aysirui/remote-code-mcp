import { assertSafeRelativePath } from '../../../../workspace/filesystem/path-safety'
import { type GitSession, splitNul } from '../../core/session'

/** 远程推送须检查完整可达历史中的路径，而非只检查当前快照。 */
export async function assertPushHistory(session: GitSession, hash: string) {
  const paths = splitNul(
    await session.run(
      [
        'log',
        '--format=',
        '--name-only',
        '--no-renames',
        '--full-history',
        '-m',
        '--root',
        '-z',
        hash,
      ],
      8 * 1024 * 1024,
    ),
  )
  for (const file of paths) {
    session.remaining()
    assertSafeRelativePath(file)
  }
}
