import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'

import { defineConfig } from 'astro/config'

/** 从相对本配置文件的 .env 路径读取官网 URL，文件缺失或未定义该字段时返回 undefined。 */
function readSiteUrl(envPath) {
  try {
    return parseEnv(readFileSync(new URL(envPath, import.meta.url), 'utf8')).PUBLIC_SITE_URL
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

// 优先使用构建进程的值，再依次读取官网目录和仓库根目录，避免受命令执行目录影响。
const siteUrl = process.env.PUBLIC_SITE_URL ?? readSiteUrl('./.env') ?? readSiteUrl('../../.env')
// 公开源地址统一使用域名根路径，空值表示不生成依赖公开地址的 SEO 信息。
const site = siteUrl ? new URL('/', siteUrl) : undefined

// 产品官网只生成静态资源，运行时不依赖 Server 和 Console。
export default defineConfig({
  output: 'static',
  site: site?.href,
  integrations: site
    ? [
        {
          name: 'rcm-website-sitemap',
          hooks: {
            // 从生成的页面路径创建官网 sitemap，文档有独立的 sitemap。
            async 'astro:build:done'({ dir, pages }) {
              const entries = pages.map(({ pathname }) => {
                const url = new URL(pathname, site).href.replaceAll('&', '&amp;')
                return `  <url><loc>${url}</loc></url>`
              })
              await writeFile(
                new URL('sitemap.xml', dir),
                [
                  '<?xml version="1.0" encoding="UTF-8"?>',
                  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
                  ...entries,
                  '</urlset>',
                  '',
                ].join('\n'),
              )
            },
          },
        },
      ]
    : [],
})
