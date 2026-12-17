import { swarm } from './tools.js'
import { receipts, publish } from './batch.js'

process.once('message', async ({wave,session,base,dir,journal}) => {
  let ready = false
  try {
    const rows = await swarm(wave,{session,limit:2,seconds:600,base,journal,onReady(){
      ready = true
      if (process.connected) process.send({ready:true})
    }})
    await publish(dir,{rows:await receipts(rows)})
  } catch (error) {
    await publish(dir,{error:error.message})
    if (!ready && process.connected) process.send({error:error.message})
  }
})
