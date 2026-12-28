import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'

// No model, URL or credential is accepted from the task or the lead's config.
export const model1214 = 'deepseek-v4p1-flash-1214'
export const profile1214 = 'nexus-1214'
const base = 'https://api.fireworks.ai/inference/v1'
const item = ['-s','freehand-code-mode.nexus-1214','-a','nexus']
const security = '/usr/bin/security'
const setup = 'Run fh-code nexus setup in a local macOS terminal first.'

export function nexus(args) {
  const [verb='status'] = args
  if (args.length>1 || !['setup','status'].includes(verb)) throw Error('Usage: fh-code nexus [setup|status]')
  if (process.platform!=='darwin') throw Error('The Nexus worker requires macOS Keychain')
  if (verb==='setup') {
    if (process.env.FREEHAND_SESSION || !process.stdin.isTTY || !process.stdout.isTTY)
      throw Error('Run fh-code nexus setup yourself in a separate interactive terminal. Do not pass a key as an argument.')
    // macOS security prompts without echoing only when -w is the very last option.
    const p = spawnSync(security,['add-generic-password','-U',...item,'-T','','-w'],{stdio:'inherit'})
    if (p.status!==0) throw Error('Keychain setup did not complete')
  }
  // Metadata only: no -g or -w, no model call and no secret in stdout.
  const p = spawnSync(security,['find-generic-password',...item],{stdio:'ignore'})
  if (p.status!==0 && p.status!==44) throw Error('Cannot check the local Keychain item')
  return {lead:'unchanged',worker:model1214,fallback:false,keychainItem:p.status===0,apiTested:false}
}

async function readKey() {
  try {
    const {stdout} = await promisify(execFile)(security,['find-generic-password',...item,'-w'],{timeout:60000})
    return stdout.trim()
  } catch { throw Error('Nexus key missing or access denied. '+setup) }
}

export async function workerLaunch(model,effort,profile,keyReader=readKey) {
  const env = {...process.env}
  for (const k of ['FH_CODE_REX','FH_CODE_MODEL','FREEHAND_SESSION']) delete env[k]
  if (!profile) return {env,flags:['--model',model,...(effort?['--effort',effort]:[])]}
  if (profile!==profile1214 || model!==model1214) throw Error('Invalid pinned worker profile; refusing fallback')
  const key = await keyReader()
  if (!key || /\s/.test(key)) throw Error('Invalid Nexus key. '+setup)
  for (const k of ['OPENAI_API_KEY','ANTHROPIC_API_KEY','OPENAI_BASE_URL','ANTHROPIC_BASE_URL']) delete env[k]
  env.FH_CODE_NEXUS_WORKER='1'
  env.FIREWORKS_API_KEY=key
  return {env,flags:['--model',model1214,'--provider','openai-chat','--api-base',base,'--api-key-env','FIREWORKS_API_KEY']}
}
