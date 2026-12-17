#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import * as tools from './tools.js'

const [file, ...args] = process.argv.slice(2)
if (!file || ['-h', '--help'].includes(file)) {
  console.log('fh-code <file.js|-> [args...]  |  fh-code search SERVER [query]\nfh-code dashboard [SESSION_ID]\nfh-code board JOURNAL [--follow]\nfh-code goal --help  |  fh-code persist --help\nfh-code check -- COMMAND [ARGS...]  (exit status only, failure tail)\nTrusted local JS with full shell permissions. Return a JSON value.\nAvailable: args, run, search, call, gather(items, fn) for independent reads with indexed errors, mapLimit, git, rex, workspace, swarm, pair, dispatch, collect, diffSummary, recover, cleanup')
} else {
  try {
    if (file === 'dashboard') {
      const { dashboard } = await import('./dashboard.js')
      dashboard(args)
    } else if (file === 'board') {
      const { board } = await import('./board.js')
      board(args)
    } else if (file === 'persist' || file === 'goal') {
      const { persist } = await import('./persist.js')
      await persist(args, file === 'goal')
    } else if (file === 'check' && args[0] === '--') {
      const { check } = await import('./check.js')
      await check(args.slice(1))
    } else {
      const value = await executeProgram()
      const json = JSON.stringify(value)
      if (json === undefined) throw new Error('Return a JSON value from your script')
      if (Buffer.byteLength(json) > 65536) throw new Error('Result exceeds 64 KiB. Filter it before returning.')
      console.log(json)
    }
  } catch (err) {
    console.error('fh-code:', err?.message ?? String(err))
    process.exitCode = 1
  }
}

async function executeProgram() {
  if (file === 'search') {
    if (!args.length) throw new Error('Expected a Freehand MCP server name')
    return tools.search(args[0], args.slice(1).join(' '))
  } else {
    const source = readFileSync(file === '-' ? 0 : file, 'utf8')
    const AsyncFunction = (async () => {}).constructor
    const execute = new AsyncFunction(...Object.keys(tools), 'args', '"use strict";\n' + source)
    return execute(...Object.values(tools), args)
  }
}
