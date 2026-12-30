import test from 'node:test'
import assert from 'node:assert/strict'
import handler, {edit} from '../netlify/functions/update.mjs'
import {readFileSync} from 'node:fs'

test('exact first match preserves status, comments, case and line endings',()=>{
  const source='/A x\r\n/a  old 302 # note\r\n/a other'
  assert.equal(edit(source,'a','https://example.org').content,source.replace('old','https://example.org'))
  assert.equal(edit(source,'/b','https://example.org').content,source+'\r\n/b https://example.org\r\n')
  const real=readFileSync('_redirects','utf8')
  assert.equal(edit(real,'/room/image','https://example.org').action,'Updated')
})

test('rejects rule injection, unsafe schemes and reserved routes',()=>{
  for(const path of ['/update','/*','/../test','/x\n/y','//example.org',''])
    assert.equal(edit('',path,'https://example.org'),null)
  for(const url of ['javascript:alert(1)','https://a\n/b https://c','https://','https://a 301'])
    assert.equal(edit('','/a',url),null)
})

test('only an authenticated same-origin save can write the current revision',async t=>{
  const origin='https://example.org'
  const post=(data,site=origin)=>handler(new Request(origin+'/update',{method:'POST',headers:{origin:site},body:new URLSearchParams(data)}))
  const password='test-only-password-12345'
  process.env.REDIRECT_PASSWORD=password
  process.env.REDIRECT_GITHUB_TOKEN='test'
  // no-referrer makes browsers send Origin: null on form POSTs.
  const login = await handler(new Request(origin + "/update"))
  assert.equal(login.headers.get("referrer-policy"), "same-origin")
  assert.equal((await post({password}, "null")).status, 403)
  const api=t.mock.method(globalThis,'fetch',async (url,options)=>{
    if(options.method==='PUT'){
      const data=JSON.parse(options.body)
      assert.equal(data.sha,'revision')
      assert.equal(Buffer.from(data.content,'base64').toString(),'/a https://new.org\n')
      return new Response()
    }
    return Response.json({encoding:'base64',sha:'revision',content:Buffer.from('/a https://old.org\n').toString('base64')})
  })
  assert.equal((await post({password:'wrong'})).status,401)
  assert.equal((await post({password},'https://other.org')).status,403)
  assert.equal((await post({token:'9999999999999.fake'})).status,401)
  const token=(await (await post({password})).text()).match(/name="token" value="([^"]+)"/)[1]
  assert.equal(api.mock.callCount(),0)
  assert.equal((await post({token,path:'/a',url:'https://new.org'})).status,200)
  assert.equal(api.mock.callCount(),2)
})

test('configuration failures never show a sign-in form that cannot work',async t=>{
  const origin='https://example.org'
  const password='test-only-16char'
  const login=()=>handler(new Request(origin+'/update/',{
    method:'POST',headers:{origin},body:new URLSearchParams({password})
  }))
  const api=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected GitHub call')})
  delete process.env.REDIRECT_PASSWORD
  delete process.env.REDIRECT_GITHUB_TOKEN
  const disabled=await handler(new Request(origin+'/update'))
  assert.equal(disabled.status,503)
  const html=await disabled.text()
  assert.match(html,/REDIRECT_PASSWORD/)
  assert.doesNotMatch(html,/<form/)
  process.env.REDIRECT_PASSWORD=password
  const missing=await login()
  assert.equal(missing.status,503)
  const message=await missing.text()
  assert.match(message,/REDIRECT_GITHUB_TOKEN/)
  assert.doesNotMatch(message,/<form/)
  process.env.REDIRECT_GITHUB_TOKEN='mock'
  const allowed=await login()
  assert.equal(allowed.status,200)
  assert.match(await allowed.text(),/Save redirect/)
  assert.equal(api.mock.callCount(),0)
})

test('forgiving input still updates the existing line or appends one',()=>{
  const source='/a https://old.org\n/b/ https://old.org'
  assert.equal(edit(source,' /a/ ',' new.org/x ').content,'/a https://new.org/x\n/b/ https://old.org')
  assert.equal(edit(source,'b','https://new.org').content,'/a https://old.org\n/b/ https://new.org')
  assert.equal(edit(source,'c','new.org').content,source+'\n/c https://new.org\n')
  for(const url of ['/x','hello','javascript:alert(1)','new.org 301']) assert.equal(edit(source,'/a',url),null)
  for(const path of ['/','//','/update/']) assert.equal(edit(source,path,'https://new.org'),null)
})

test('GitHub failures name the cause on read and write',async t=>{
  process.env.REDIRECT_PASSWORD='test-only-16char'
  process.env.REDIRECT_GITHUB_TOKEN='mock'
  const origin='https://example.org'
  const post=data=>handler(new Request(origin+'/update',{method:'POST',headers:{origin},body:new URLSearchParams(data)}))
  const token=(await (await post({password:'test-only-16char'})).text()).match(/name="token" value="([^"]+)"/)[1]
  t.mock.method(console,'error',()=>{})
  let readStatus=401
  t.mock.method(globalThis,'fetch',async (url,options)=>
    options.method==='PUT' ? new Response('',{status:403}) : Response.json(
      {encoding:'base64',sha:'x',content:Buffer.from('/a https://old.org\n').toString('base64')},{status:readStatus}))
  const save=()=>post({token,path:'/a',url:'https://new.org'})
  let result=await save()
  assert.equal(result.status,502)
  assert.match(await result.text(),/401.*expired/)
  readStatus=200
  result=await save()
  assert.equal(result.status,502)
  assert.match(await result.text(),/403.*read and write/)
})
