import {createServer} from 'node:http';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, writeFile, stat} from 'node:fs/promises';
import {resolve, sep, extname, relative, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';

const port=Number(process.env.PORT||3000);
const origin=new URL(process.env.JOURNAL_ORIGIN||`http://localhost:${port}`).origin;
const secure=origin.startsWith('https:');
const development=process.env.JOURNAL_DEV_MAIL==='1' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
const source=fileURLToPath(new URL('../DreamDayJourneyJournal/wwwroot/',import.meta.url));
const runAsp=process.env.JOURNAL_RUNASP==='1';
const deploymentRoot=fileURLToPath(new URL('.',import.meta.url));
const publicRoot=runAsp?resolve(deploymentRoot,'site'):resolve(process.env.JOURNAL_WEB_ROOT||source);
const servesRazor=publicRoot!==resolve(source);
const storage=resolve(process.env.JOURNAL_DATA_DIR||(runAsp?resolve(deploymentRoot,'../private/journal-data'):'journal-data'));
const dataBoundary=runAsp?resolve(deploymentRoot):publicRoot;
const storageLocation=relative(dataBoundary,storage);
if(storageLocation===''||(!isAbsolute(storageLocation)&&storageLocation!=='..'&&!storageLocation.startsWith('..'+sep)))throw new Error('Journal data must be outside the web root.');
const storeFile=resolve(storage,'state.json');
const staticTypes={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.css':'text/css','.wasm':'application/wasm','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.svg':'image/svg+xml','.dll':'application/octet-stream'};
const supportUrl=readSupportUrl(process.env.JOURNAL_REVOLUT_SUPPORT_URL);

function readSupportUrl(value){
  if(!value?.trim())return null;
  try {
    const url=new URL(value.trim());
    const host=url.hostname;
    const revolut=host==='revolut.me'||host==='revolut.com'||host.endsWith('.revolut.com');
    if(revolut&&url.protocol==='https:'&&!url.username&&!url.password&&!url.port)return url.href;
  } catch {}
  console.warn('JOURNAL_REVOLUT_SUPPORT_URL must be a valid HTTPS Revolut link. Support is disabled.');
  return null;
}

const minute=60_000;
const maxBody=16*1024*1024;
const hash=value=>createHash('sha256').update(value).digest('hex');
const secret=()=>randomBytes(32).toString('base64url');
const normalizeEmail=value=>typeof value==='string'?value.trim().toLowerCase():'';
const validEmail=value=>value.length<=254&&/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value)&&!value.startsWith('-');
const cookieName=secure?'__Host-journal':'journal';
const attempts=new Map();
let lock=Promise.resolve();

await mkdir(storage,{recursive:true,mode:0o700});

function transaction(work){
  const operation=lock.then(async()=>{
    let state;
    try{state=JSON.parse(await readFile(storeFile,'utf8'));}
    catch(error){if(error.code!=='ENOENT')throw error;state={tokens:{},sessions:{},projects:{}};}
    const now=Date.now();
    for(const collection of [state.tokens,state.sessions]){
      for(const [id,value] of Object.entries(collection))if(value.expires<=now)delete collection[id];
    }
    const result=await work(state);
    if(result.write){
      await writeFile(storeFile+'.tmp',JSON.stringify(state),{mode:0o600});
      await rename(storeFile+'.tmp',storeFile);
    }
    return result;
  });
  lock=operation.catch(()=>{});
  return operation;
}

function allowed(key,maximum,window){
  const now=Date.now();
  for(const [id,value] of attempts)if(value.until<=now)attempts.delete(id);
  const entry=attempts.get(key)||{count:0,until:now+window};
  attempts.set(key,entry);
  return ++entry.count<=maximum;
}

async function sendMail(email,url,invite){
  if(development){console.log(`[local mail] ${email} ${url}`);return;}
  const from=normalizeEmail(process.env.JOURNAL_MAIL_FROM);
  const host=process.env.JOURNAL_SMTP_HOST?.trim();
  const port=Number(process.env.JOURNAL_SMTP_PORT||587);
  const user=process.env.JOURNAL_SMTP_USER?.trim();
  const pass=process.env.JOURNAL_SMTP_PASSWORD;
  if(!validEmail(from)||!host||![465,587].includes(port)||!user||!pass){
    console.error('Journal SMTP settings are missing or invalid.');
    throw new Error('Invalid SMTP settings');
  }
  const {default:nodemailer}=await import('nodemailer');
  const transport=nodemailer.createTransport({
    host,port,secure:port===465,requireTLS:port!==465,auth:{user,pass},
    connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000
  });
  const subject=invite?'Invitation to Dream Day Journey Journal':'Sign in to Dream Day Journey Journal';
  try{
    await transport.sendMail({from,to:email,subject,text:url});
  }catch(error){
    const code=typeof error.code==='string'&&/^[A-Z_]{1,32}$/.test(error.code)?error.code:'unknown';
    const status=Number.isInteger(error.responseCode)?error.responseCode:'none';
    console.error(`Journal SMTP delivery failed (code: ${code}, SMTP status: ${status}).`);
    throw error;
  }
}

async function body(req,limit=16384){
  if(Number(req.headers['content-length'])>limit)throw Object.assign(new Error('Body too large'),{status:413});
  const chunks=[];
  let size=0;
  for await(const chunk of req){
    size+=chunk.length;
    if(size>limit)throw Object.assign(new Error('Body too large'),{status:413});
    chunks.push(chunk);
  }
  const input=Buffer.concat(chunks).toString();
  try{return req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')?Object.fromEntries(new URLSearchParams(input)):JSON.parse(input);}
  catch{throw Object.assign(new Error('Invalid request'),{status:400});}
}

function json(res,status,value,headers={}){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});
  res.end(JSON.stringify(value));
}

const outcome=(status,value,write=false,headers={})=>({status,value,write,headers});
const cookie=(value,age)=>`${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure?'; Secure':''}`;
const cookieToken=req=>req.headers.cookie?.split(';').map(value=>value.trim()).find(value=>value.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'';
const lookup=(state,token)=>state.sessions[hash(token)]?.email;
const myProject=(state,email)=>Object.values(state.projects).find(project=>project.owner===email||project.partner===email);
const signInUrl=token=>new URL('/journal/sign-in?token='+token,origin).href;
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;

async function api(req,res,url){
  const method=req.method;
  const path=url.pathname;
  if(method==='GET'&&path==='/journal/support')return json(res,200,{url:supportUrl});
  if(method!=='GET'&&req.headers.origin!==origin)return json(res,403,{error:'Origin rejected'});
  if(method==='POST'&&path==='/journal/create'){
    const input=await body(req);
    const email=normalizeEmail(input?.email);
    const name=typeof input?.name==='string'?input.name.trim():'';
    if(!validEmail(email)||!name||name.length>120)
      return json(res,400,{error:'Enter a journal name and a valid email address.'});
    if(!allowed('create:'+req.socket.remoteAddress,10,15*minute))
      return json(res,429,{error:'Try again in 15 minutes.'});
    const result=await transaction(state=>{
      if(myProject(state,email))
        return outcome(409,{error:'This email is already in use. Open your saved recovery link or request an email sign-in link.'});
      const id=randomUUID(), recovery=secret(), session=secret(), seconds=30*24*60*60;
      state.projects[id]={id,owner:email,data:{invitation:{names:name}},revision:1,recoveryHash:hash(recovery)};
      state.sessions[hash(session)]={email,expires:Date.now()+seconds*1000};
      return outcome(201,{recoveryUrl:signInUrl(recovery)},true,{'Set-Cookie':cookie(session,seconds)});
    });
    return json(res,result.status,result.value,result.headers);
  }
  if(method==='POST'&&path==='/journal/request'){
    const email=normalizeEmail((await body(req))?.email);
    if(!validEmail(email))return json(res,400,{error:'Enter a valid email address.'});
    if(!allowed('ip:'+req.socket.remoteAddress,15,15*minute)||!allowed('mail:'+email,4,15*minute))
      return json(res,429,{error:'Try again in 15 minutes.'});
    const token=secret();
    await transaction(state=>{
      state.tokens[hash(token)]={email,expires:Date.now()+20*minute};
      return {write:true};
    });
    try{await sendMail(email,signInUrl(token),false);}
    catch{await transaction(state=>{delete state.tokens[hash(token)];return {write:true};});
      return json(res,503,{error:'Email is temporarily unavailable.'});}
    return json(res,200,{ok:true,developmentMail:development});
  }
  if(method==='GET'&&path.startsWith('/journal/guest/')){
    const token=path.slice('/journal/guest/'.length);
    if(!tokenPattern.test(token))return json(res,404,{error:'Photo quest not found.'});
    const result=await transaction(state=>{
      const project=Object.values(state.projects).find(item=>item.guestQuest?.token===token);
      return project?outcome(200,project.guestQuest.content):outcome(404,{error:'Photo quest not found.'});
    });
    return json(res,result.status,result.value);
  }
  if(path==='/journal/sign-in'){
    if(method==='GET'){
      const token=url.searchParams.get('token')||'';
      if(!tokenPattern.test(token))return json(res,400,{error:'This link is invalid.'});
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
        'Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"});
      return res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sign in to your wedding journal</title><h1>Sign in to your wedding journal</h1><form action="/journal/sign-in" method="post"><input type="hidden" name="token" value="${token}"><button type="submit">Confirm sign-in</button></form></html>`);
    }
    if(method==='POST'){
      const {token}=await body(req)||{};
      if(typeof token!=='string'||!tokenPattern.test(token))return json(res,400,{error:'This link is invalid.'});
      const result=await transaction(state=>{
        const tokenHash=hash(token);
        const recoveryProject=Object.values(state.projects).find(project=>project.recoveryHash===tokenHash);
        const entry=state.tokens[tokenHash]||(recoveryProject?{email:recoveryProject.owner}:null);
        if(!entry)return outcome(410,{error:'This link has expired or has already been used.'});
        if(entry.project){
          const project=state.projects[entry.project];
          const existing=myProject(state,entry.email);
          if(!project||project.invited!==entry.email||(existing&&existing.id!==project.id))
            return outcome(409,{error:'This invitation is no longer valid.'});
          project.partner=entry.email;
          delete project.invited;
        }
        delete state.tokens[tokenHash];
        delete state.sessions[hash(cookieToken(req))];
        const session=secret(), seconds=30*24*60*60;
        state.sessions[hash(session)]={email:entry.email,expires:Date.now()+seconds*1000};
        return outcome(303,{},true,{Location:'/studio/index.html?signed-in=1','Set-Cookie':cookie(session,seconds)});
      });
      return json(res,result.status,result.value,result.headers);
    }
  }

  const input=method==='POST'||method==='PUT'?await body(req,path==='/journal/project'?maxBody:16384):null;
  const result=await transaction(state=>{
    const token=cookieToken(req),email=lookup(state,token);
    if(path==='/journal/session'&&method==='GET')return outcome(200,{enabled:true,email:email||null,razorPages:servesRazor});
    if(!email)return outcome(401,{error:'Sign in to your journal.'});
    if(path==='/journal/logout'&&method==='POST'){
      delete state.sessions[hash(token)];
      return outcome(200,{ok:true},true,{'Set-Cookie':cookie('',0)});
    }
    const project=myProject(state,email);
    if(path==='/journal/recovery-link'&&method==='POST'){
      if(!project||project.owner!==email)return outcome(403,{error:'Only the journal owner can replace the recovery link.'});
      const recovery=secret();
      project.recoveryHash=hash(recovery);
      return outcome(200,{recoveryUrl:signInUrl(recovery)},true);
    }
    if(path==='/journal/project'){
      if(method==='GET')return outcome(200,{project:project?{data:project.data,revision:project.revision,owner:project.owner===email}:null});
      const journal=input?.data;
      if(!journal||typeof journal!=='object'||Array.isArray(journal)||typeof journal.invitation?.names!=='string'||!journal.invitation.names.trim())
        return outcome(400,{error:'Enter the couple names.'});
      if(method==='POST'){
        if(project)return outcome(409,{error:'This account already has a journal.'});
        const id=randomUUID();
        state.projects[id]={id,owner:email,data:journal,revision:1};
        return outcome(201,{revision:1,owner:true},true);
      }
      if(method==='PUT'){
        if(!project)return outcome(404,{error:'Journal not found.'});
        if(input.revision!==project.revision)return outcome(409,{error:'The journal was updated on another device. Copy your unsaved changes, then refresh.'});
        project.data=journal;
        return outcome(200,{revision:++project.revision},true);
      }
    }
    if(path==='/journal/guest-link'&&method==='POST'){
      if(!project)return outcome(404,{error:'Journal not found.'});
      const {title,tasks,style}=input||{};
      if(typeof title!=='string'||title.length>300||!Array.isArray(tasks)||!tasks.length||
        tasks.length>12||!tasks.every(task=>typeof task==='string'&&task.length<=300))
        return outcome(400,{error:'Generate photo quest tasks first.'});
      const publicStyle=Object.fromEntries(['preset','paper','ink','line','font','frame','motif']
        .filter(field=>typeof style?.[field]==='string'&&style[field].length<=40)
        .map(field=>[field,style[field]]));
      const token=project.guestQuest?.token||secret();
      project.guestQuest={token,content:{title,tasks,style:publicStyle}};
      return outcome(200,{token},true);
    }
    if(path==='/journal/invite'&&method==='POST'){
      if(!project||project.owner!==email)return outcome(403,{error:'Only the journal owner can send an invitation.'});
      const partner=normalizeEmail(input?.email);
      if(!validEmail(partner)||partner===email)return outcome(400,{error:'Enter your partner email address.'});
      if(project.partner||myProject(state,partner))return outcome(409,{error:'This journal already has a partner or that email is linked to another journal.'});
      if(!allowed('invite:'+email,6,60*minute))return outcome(429,{error:'Try again later.'});
      const token=secret();
      for(const [id,entry] of Object.entries(state.tokens))if(entry.project===project.id)delete state.tokens[id];
      project.invited=partner;
      state.tokens[hash(token)]={email:partner,project:project.id,expires:Date.now()+24*60*minute};
      return {...outcome(200,{ok:true},true),mail:{partner,token}};
    }
    return outcome(404,{error:'Not found.'});
  });
  if(result.mail){
    const {partner,token}=result.mail;
    try{await sendMail(partner,signInUrl(token),true);}
    catch{
      await transaction(state=>{delete state.tokens[hash(token)];return {write:true};});
      return json(res,503,{error:'Email is temporarily unavailable.'});
    }
  }
  return json(res,result.status,result.value,result.headers);
}

async function serve(req,res){
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Content-Type-Options','nosniff');
  const url=new URL(req.url,origin);
  if(url.pathname.startsWith('/journal/'))return api(req,res,url);
  if(!['GET','HEAD'].includes(req.method))return json(res,405,{error:'Method not allowed'});
  if(url.pathname==='/'&&!servesRazor&&!url.searchParams.has('demo')){
    res.writeHead(302,{Location:'/studio/index.html'});return res.end();
  }
  let path=resolve(publicRoot,'.'+decodeURIComponent(url.pathname));
  if(path!==publicRoot&&!path.startsWith(publicRoot+sep))return json(res,404,{error:'Not found'});
  if((await stat(path).catch(()=>null))?.isDirectory())path=resolve(path,'index.html');
  if(!(await stat(path).catch(()=>null))?.isFile()&&['/create-board','/wedding-demo','/guests'].includes(url.pathname.replace(/\/$/,'')))path=resolve(publicRoot,'index.html');
  const content=await readFile(path).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(!content)return json(res,404,{error:'Not found'});
  res.writeHead(200,{'Content-Type':staticTypes[extname(path)]||'application/octet-stream'});
  res.end(req.method==='HEAD'?undefined:content);
}

createServer((req,res)=>serve(req,res).catch(error=>{
  if(!error.status)console.error(error.message);
  if(!res.headersSent)json(res,error.status||500,{error:error.status?'Invalid request.':'Server error.'});
})).listen(port,development?'127.0.0.1':'0.0.0.0',()=>console.log(`Journal: ${origin}`));
