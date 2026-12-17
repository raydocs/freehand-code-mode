const [server] = args
const ids = await call(server, 'list')
return mapLimit(ids, 2, async id => {
  const ticket = await call(server, 'detail', {id})
  return ticket.title
})
