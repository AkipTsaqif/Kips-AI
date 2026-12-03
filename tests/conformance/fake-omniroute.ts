import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const server = createServer(async (req, res) => {
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'fixture-model', object: 'model' }] }));
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  const name = req.url === '/v1/embeddings' ? 'embeddings-basic' : body.stream ? (body.tools ? 'chat-stream-tools' : 'chat-stream-basic') : 'chat-basic';
  const fixture = JSON.parse(await readFile(`tests/fixtures/upstream/${name}.json`, 'utf8'));
  const response = fixture.response;
  res.writeHead(response.status, response.headers);
  res.end(response.sse ? response.sse.join('\n\n') + '\n\n' : JSON.stringify(response.body));
});
server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${(server.address() as { port: number }).port}/v1`));
