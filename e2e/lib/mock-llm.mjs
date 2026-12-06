import { createServer } from 'node:http'

export const model = 'mock-model'
export const reply = 'e2e-mock-reply'

/** An OpenAI-compatible upstream on loopback. `count` is the number of chat requests that reached it. */
export async function startMockLlm() {
  let count = 0
  const server = createServer((request, response) => {
    const json = value => {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(value))
    }
    if (request.url.endsWith('/models')) return json({ object: 'list', data: [{ id: model, object: 'model' }] })
    if (!request.url.endsWith('/chat/completions')) {
      response.statusCode = 404
      return response.end()
    }
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      count++
      const base = { id: 'e2e', model }
      if (!JSON.parse(body).stream) {
        return json({ ...base, object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })
      }
      response.setHeader('content-type', 'text/event-stream')
      for (const choice of [{ delta: { role: 'assistant', content: reply }, finish_reason: null }, { delta: {}, finish_reason: 'stop' }]) {
        response.write('data: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }] }) + '\n\n')
      }
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    get count() { return count },
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }),
  }
}
