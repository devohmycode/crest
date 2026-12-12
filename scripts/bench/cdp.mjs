// The DevTools protocol, as much of it as the bench uses: the list of pages a WebView2 debugging port shows, and the
// evaluation of an expression in one of them.

export async function pages(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  return (await response.json()).filter((t) => t.type === "page");
}

export class Page {
  /** @param {{ url: string, webSocketDebuggerUrl: string }} target */
  static async open(target) {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error(`cannot reach ${target.url}`));
    });
    return new Page(target.url, ws);
  }

  constructor(url, ws) {
    this.url = url;
    this.ws = ws;
    this.next = 0;
    this.waiting = new Map();
    ws.onmessage = (m) => {
      const message = JSON.parse(m.data);
      const done = this.waiting.get(message.id);
      if (!done) return;
      this.waiting.delete(message.id);
      done(message);
    };
    ws.onclose = () => {
      for (const done of this.waiting.values()) done({ error: { message: "page closed" } });
      this.waiting.clear();
    };
  }

  send(method, params = {}) {
    return new Promise((resolve) => {
      const id = ++this.next;
      this.waiting.set(id, resolve);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** The value of an expression (awaited when it is a promise); throws what it throws. */
  async evaluate(expression) {
    const answer = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (answer.error) throw new Error(`${this.url}: ${answer.error.message}`);
    const { result, exceptionDetails } = answer.result;
    if (exceptionDetails) throw new Error(`${this.url}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
  }

  close() {
    this.ws.close();
  }
}
