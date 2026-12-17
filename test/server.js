import { createInterface } from 'node:readline'
for await (const line of createInterface({input: process.stdin})) {
  const {id, method, params} = JSON.parse(line)
  if (id === undefined) continue
  let result
  if (method === 'initialize') result = {
    protocolVersion: params.protocolVersion, capabilities: {tools:{}},
    serverInfo: {name:'fixture', version:'1'}
  }
  if (method === 'tools/list') result = {tools: ['list','detail'].map(name => ({
    name, description: name + ' tickets', inputSchema:{type:'object'}
  }))}
  if (method === 'tools/call') {
    const {name, arguments: data} = params
    const ticket = {id:data.id, title:'issue ' + data.id, log:'x'.repeat(10000)}
    const text = name === 'list' ? '[1,2,3]' : JSON.stringify(ticket)
    result = {content:[{type:'text', text}]}
  }
  console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
}
