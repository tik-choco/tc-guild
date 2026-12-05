import http from 'node:http';
let n = 0;
const port = Number(process.argv[2] || 18999);
http.createServer((req, res) => {
  const send = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
  if (req.url.endsWith('/models')) return send({ object: 'list', data: [{ id: 'mock-model', object: 'model' }] });
  if (req.url === '/count') return send({ n });
  req.resume();
  req.on('end', () => { n++; send({ id: 'x', object: 'chat.completion', model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }); });
}).listen(port, '127.0.0.1', () => console.log('mock on', port));
