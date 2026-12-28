import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { model1214, profile1214, workerLaunch } from './nexus.js'
import { turn } from './persist.js'

const leads = {
  astra: {model:'gpt-6.3-astra',provider:'openai-responses'},
  opus: {model:'claude-opus-5-6',provider:'anthropic'}
}

// Conservative bilingual policy. Only user text enters the decision, never a tool result.
const sensitive = /安全|隐私|敏感|认证|鉴权|密钥|密码|凭据|权限|登录|支付|生产环境|部署|迁移|上线|删除|发布|删库|回滚|security|privacy|auth\w*|secret|credential|password|permission|payment|production|deploy|migration|delete|rollback|push\b/i
const hard = /架构|根因|疑难|设计|规划|分析方案|决策|权衡|全面|系统性|全局|跨模块|多模块|重构|审查|评审|验收|竞态|并发|性能|深度|深入|仔细|复杂|高难度|architecture|design|root cause|investigate|tradeoff|refactor|review|concurrency|race condition|performance|deeply|thorough/i
const routine = /翻译|润色|改写|注释|文档|排版|格式化|错别字|拼写|重命名|改名|摘要|总结|提取|整理日志|列出|转换|解释这|简单介绍|translate|proofread|typo|summari[sz]e|formatting|reformat|rename|docstring|comments?\b|extract\b|\breadme\b/i
const boundedCode = /单元测试|补测试|写测试|测试用例|补全类型|类型标注|样板代码|补充类型|添加类型|unit tests?|write tests?|test cases?|boilerplate|type hints?|type annotations?/i
const followup = /^(继续|接着|然后呢|再来|刚才|上面|上次|按之前|照上|接下来|这个|那个|它|再改|再加|重新|改成|换成|continue\b|go on\b|that one\b|do it\b|same as\b|now (?:do|change|add)\b|try again\b)/i
const secret = /(?:\bfw_|\bsk-|\bghp_|\bAKIA)[a-zA-Z0-9_-]{12,}|BEGIN [A-Z ]*PRIVATE KEY|Bearer\s+\S{12,}/i

function parseTask(raw) {
  const text = raw.trim()
  if (secret.test(text)) throw Error('疑似凭据，未发送。请删除敏感内容。')
  const prefix = /^@(lead|1214)(?:\s+|$)/i.exec(text)
  const message = text.slice(prefix?.[0].length??0).trim()
  if (!message || message.startsWith('/')) throw Error('请输入任务描述；不支持转发斜杠命令。')
  return {message,force:prefix?.[1].toLowerCase()}
}

export function route(raw,lead='astra',previous) {
  if (!Object.hasOwn(leads,lead)) throw Error('Expected --lead astra or --lead opus')
  const {message,force} = parseTask(raw)
  const pick = (role,reason,effort) => ({role,model:role==='lead'?leads[lead].model:model1214,effort,reason})
  const primary = reason => pick('lead',reason,'high')
  if (force==='lead') return primary('手动指定主模型')
  if (sensitive.test(message)) {
    if (force) throw Error('敏感或高影响操作不能指定 1214。请先移除敏感数据并交给主模型。')
    return primary('敏感或高影响任务')
  }
  if (force==='1214') return pick('1214','手动指定固定版本','low')
  if (hard.test(message) || message.length>1800 || message.split(/然后|并且|接着|同时|还要|\band then\b/i).length>=3)
    return primary('高难度、多阶段或长输入')
  if (previous && followup.test(message)) return pick(previous.role,'承接上一轮上下文',previous.effort)
  if (followup.test(message)) return primary('缺少可承接的历史')
  if (boundedCode.test(message)) return pick('1214','边界清晰的常规编码','low')
  if (routine.test(message)) return pick('1214','机械变换或短文本处理','low')
  return primary('意图未明确，保守选择主模型')
}

// Freehand binds providers to sessions. Never resume one provider's session with the other.
export function conversation(lead,{invoke=turn,launch=workerLaunch}={}) {
  const ids = new Map()
  let previous, busy=false
  const preview = text => route(text,lead,previous)
  return {preview,async send(text,signal) {
    if (busy) throw Error('A turn is already running')
    const decision = preview(text)
    const {message} = parseTask(text)
    const {role,model,effort} = decision
    const id = ids.get(role)
    busy=true
    try {
      signal.throwIfAborted()
      let flags, env
      if (role==='1214') {
        const ds = await launch(model,effort,profile1214)
        env = ds.env
        flags = id ? ['--resume',id,'--model',model] : ds.flags
      } else {
        flags = id ? ['--resume',id,'--model',model] : ['--provider',leads[lead].provider,'--model',model]
        env = {...process.env}
        delete env.FIREWORKS_API_KEY
      }
      for (const k of ['FH_CODE_REX','FH_CODE_MODEL','FREEHAND_SESSION']) delete env[k]
      env.FH_CODE_HYBRID='1'
      flags.push('--effort',effort)
      signal.throwIfAborted()
      const result = await invoke(flags,message,signal,id,env)
      signal.throwIfAborted()
      if (!result?.id || !result.summary || (id && id!==result.id) || ids.get(role==='lead'?'1214':'lead')===result.id)
        throw Error('Unexpected Freehand session or empty answer. No retry.')
      ids.set(role,result.id)
      previous=decision
      return result.summary
    } catch (error) {
      previous=undefined
      throw error
    } finally { busy=false }
  }}
}

export async function hybrid(command,args) {
  if (args.length===1 && ['--help','-h'].includes(args[0])) return console.log('fh-code hybrid [--lead astra|opus]  /  fh-code route [--lead astra|opus] -- TASK\nLocal rules. Preview: /route TASK. Override: @lead TASK or @1214 TASK. Quit: /exit.\nSeparate Freehand histories, shared working tree. Only run hybrid in a trusted project. No automatic model fallback.')
  const {values:{lead},positionals} = parseArgs({args,allowPositionals:true,options:{lead:{type:'string',default:'astra'}}})
  if (!Object.hasOwn(leads,lead)) throw Error('Expected --lead astra or --lead opus')
  if (command==='route') return console.log(JSON.stringify(route(positionals.join(' '),lead)))
  if (positionals.length || process.env.FREEHAND_SESSION || process.env.FH_CODE_HYBRID || !process.stdin.isTTY || !process.stdout.isTTY)
    throw Error('Start fh-code hybrid [--lead astra|opus] yourself in a fresh interactive terminal, outside Freehand.')
  console.log(`Hybrid · ${leads[lead].model} + ${model1214}\n本地规则按轮选路。两边历史独立，共用当前工作目录。仅用于可信项目。\n每条任务会调用一个模型并可能产生费用；不要输入凭据。/route 任务 只预览；@lead / @1214 指定；/exit 退出。`)
  const ctrl = new AbortController()
  const stop = () => ctrl.abort()
  const ui=createInterface({input:process.stdin,output:process.stdout,historySize:0})
  ui.on('close',stop)
  ui.on('SIGINT',stop)
  process.on('SIGINT',stop)
  process.on('SIGTERM',stop)
  const chat=conversation(lead)
  try {
    while (!ctrl.signal.aborted) {
      const raw=(await ui.question('hybrid › ',{signal:ctrl.signal})).trim()
      if (!raw) continue
      if (raw==='/exit') break
      const preview=raw.startsWith('/route ')
      const text=preview ? raw.slice(7) : raw
      try {
        const d=chat.preview(text)
        console.log(`[${d.model} · ${d.effort}] ${d.reason}`)
        if (!preview) console.log(await chat.send(text,ctrl.signal))
      } catch (err) {
        if (!ctrl.signal.aborted) console.error(err.message,'未自动重试或换模。')
      }
    }
  } catch (err) { if (!ctrl.signal.aborted) throw err }
  finally { ui.close();process.off('SIGINT',stop);process.off('SIGTERM',stop) }
}
