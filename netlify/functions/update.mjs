import { createHmac, timingSafeEqual } from 'node:crypto'

export const config = {
  path: ['/update', '/update/'],
  rateLimit: { windowSize: 60, windowLimit: 10, aggregateBy: ['ip'] }
}

const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'Referrer-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow'
}

function page(message = '', token = '', status = 200) {
  const disabled = status === 503
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Redirects | Shawn Charles</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#101722;color:#f4f6fa;font:16px/1.5 system-ui;display:grid;place-items:center;min-height:100svh}
main{width:min(92%,460px);padding:clamp(22px,5vw,40px);background:#192433;border:1px solid #364456;border-radius:18px}
small{color:#77e3ca;letter-spacing:.15em;font-weight:700}h1{margin:12px 0;font-size:30px}p,a{color:#c8d5e4}
label{display:block;margin-top:20px}input,button{width:100%;padding:13px;border-radius:8px;font:inherit}
input{margin-top:6px;background:#101722;color:white;border:1px solid #607086}
button{background:#77e3ca;color:#102328;font-weight:bold;border:0;margin:24px 0 12px;cursor:pointer}
</style><main><small>SHAWN CHARLES / ADMIN</small>
<h1>${disabled ? 'Editor unavailable' : token ? 'Edit a redirect' : 'Redirect sign-in'}</h1>
${message ? '<p role="status">'+message+'</p>' : ''}
${disabled ? '' : `<form method="post">
${token ? `<input type="hidden" name="token" value="${token}">
<p>Existing paths are updated. New paths are added. Capitalization matters.</p>
<label>Short path<input required name="path" placeholder="/newsletter" maxlength="200" autocapitalize="none" spellcheck="false"></label>
<label>Destination URL<input required type="text" inputmode="url" autocapitalize="none" spellcheck="false" name="url" maxlength="2048" placeholder="https://example.com/news"></label>
<button>Save redirect</button>` : `<label>Admin password<input required type="password" name="password" autocomplete="current-password"></label><button>Continue</button>`}
</form>`}${token ? '<a href="/update">Close editor</a>' : ''}</main></html>`, {headers,status})
}

// Netlify treats /path and /path/ as the same rule.
const stripSlash = path => path.replace(/(.)\/$/, '$1')

export function edit(source, path, url) {
  if (typeof path !== 'string' || typeof url !== 'string') return null
  path = path.trim()
  url = url.trim()
  if (!path.startsWith('/')) path = '/' + path
  path = stripSlash(path)
  // Allow "example.com/news" without a scheme.
  if (/^[\w-]+(\.[\w-]+)+(?:[/?#]|$)/.test(url)) url = 'https://' + url
  if (path.length > 200 || !/^\/[\w~-][\w.~/-]*$/.test(path) ||
      path.split('/').slice(1).some(part => !part || part === '.' || part === '..') ||
      /^\/update(?:\/|$)/i.test(path) ||
      url.length > 2048 || !/^https?:\/\/[^/]/i.test(url) || /[\s\x00-\x1f\x7f\\]/.test(url) ||
      !URL.canParse(url)) return null
  const target = new URL(url)
  if (target.username || target.password) return null

  const lines = source.split('\n')
  for (const [i, line] of lines.entries()) {
    const match = line.match(/^(\s*(\S+)\s+)(\S+)/)
    if (!match || stripSlash(match[2]) !== path) continue
    lines[i] = match[1] + url + line.slice(match[0].length)
    return { content: lines.join('\n'), action: 'Updated' }
  }
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const separator = source && !source.endsWith('\n') ? newline : ''
  return { content: source + separator + path + ' ' + url + newline, action: 'Added' }
}

function githubError(response) {
  const reason = {
    401: 'The token is invalid or expired. Replace REDIRECT_GITHUB_TOKEN in Netlify and redeploy.',
    403: 'The token lacks Contents read and write access, or GitHub is rate limiting it.',
    404: 'The token cannot access this repository. Give it Contents read and write access.'
  }[response.status] || 'Check GitHub before retrying.'
  console.error('GitHub request failed with status', response.status)
  return `Not saved. GitHub returned ${response.status}. ${reason}`
}

function equal(a,b) {
  const left = Buffer.from(a), right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left,right)
}

export default async function handler(request) {
  const { REDIRECT_PASSWORD: password, REDIRECT_GITHUB_TOKEN: key } = process.env
  if (!password?.trim())
    return page('Set REDIRECT_PASSWORD for production Functions in Netlify and redeploy.', '', 503)
  if (request.method === 'GET') return page()
  if (request.method !== 'POST') return page('Method unavailable.', '', 405)
  const origin = new URL(request.url).origin
  if (request.headers.get('origin') !== origin ||
      !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))
    return page('Request rejected.', '', 403)
  const body = new URLSearchParams(await request.text())
  const sign = time => time + '.' + createHmac('sha256', password).update(origin + ':' + time).digest('hex')
  const fresh = () => sign(String(Date.now() + 300000))
  const token = body.get('token')
  if (!token) {
    if (!equal(body.get('password') || '',password)) return page('Incorrect password.', '', 401)
    if (!key?.trim())
      return page('Set REDIRECT_GITHUB_TOKEN for production Functions in Netlify and redeploy.', '', 503)
    return page('',fresh())
  }
  if (!key?.trim()) return page('GitHub access is unavailable. Sign in again after redeploying.', '', 503)
  const expires = token.split('.')[0]
  if (!(Number(expires) > Date.now()) || !equal(token,sign(expires)))
    return page('Please sign in again.', '', 401)

  const endpoint = 'https://api.github.com/repos/CharlesCreativeContent/Portfolio2021/contents/_redirects'
  const auth = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }
  try {
    const read = await fetch(endpoint+'?ref=main',{headers:auth,cache:'no-store'})
    if (!read.ok) return page(githubError(read),token,502)
    const file = await read.json()
    if (file.encoding !== 'base64' || !file.content) throw Error()
    const source = Buffer.from(file.content,'base64').toString()
    const change = edit(source, body.get('path') || '', body.get('url') || '')
    if (!change) return page('Enter a short path and a valid HTTP or HTTPS URL.',token,400)
    if (source === change.content) return page('Already saved.',token)
    const write = await fetch(endpoint,{method:'PUT',headers:auth,body:JSON.stringify({
      branch:'main', sha:file.sha, message:'Update site redirect',
      content:Buffer.from(change.content).toString('base64')
    })})
    if (write.status === 409) return page('The file changed. Review it before retrying.',token,409)
    if (!write.ok) return page(githubError(write),token,502)
    return page(change.action + ' redirect in GitHub. It goes live after deployment.', token)
  } catch (error) {
    console.error('Redirect save failed:', error.name)
    return page('Could not confirm the save. Check GitHub before retrying.',token,502)
  }
}
