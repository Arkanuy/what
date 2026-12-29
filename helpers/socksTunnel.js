// helpers/socksTunnel.js
// Local no-auth SOCKS5 listener that forwards to an authenticated upstream SOCKS5.
// Chrome cannot send SOCKS5 credentials, so the browser dials this and this
// authenticates upstream. Replaces tunnel.exe.
//
//   node socksTunnel.js -L=:50000 -F=socks5://user:pass@proxy.example:10000

const net = require("net");
const { SocksClient } = require("socks");

const flag = k =>
  (process.argv.slice(2).find(a => a.startsWith(`-${k}=`)) || "").slice(3);

const listenPort = parseInt(flag("L").replace(/^:/, ""), 10);
const up = new URL(flag("F"));

if (!listenPort || !up.hostname || !up.port) {
  console.error("usage: node socksTunnel.js -L=:PORT -F=socks5://user:pass@host:port");
  process.exit(1);
}

// Reads exactly n bytes from the client, keeping whatever else already arrived
// so it can be flushed into the upstream socket after the handshake reply.
function reader(sock) {
  let buf = Buffer.alloc(0);
  let wake = null;
  let closed = false;
  const kick = () => {
    if (wake) {
      const w = wake;
      wake = null;
      w();
    }
  };
  sock.on("data", d => {
    buf = Buffer.concat([buf, d]);
    kick();
  });
  sock.on("close", () => {
    closed = true;
    kick();
  });
  sock.on("error", () => {
    closed = true;
    kick();
  });
  const read = async n => {
    while (buf.length < n) {
      if (closed) throw new Error("client closed during handshake");
      await new Promise(r => {
        wake = r;
      });
    }
    const out = buf.subarray(0, n);
    buf = buf.subarray(n);
    return out;
  };
  read.rest = () => buf;
  return read;
}

const reply = (sock, code) =>
  sock.write(Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]));

net
  .createServer(async client => {
    client.once("error", () => client.destroy());
    try {
      const read = reader(client);
      const [ver, methods] = await read(2);
      if (ver !== 5) throw new Error("not socks5");
      await read(methods);
      client.write(Buffer.from([5, 0]));

      const [, cmd, , atyp] = await read(4);
      let host;
      if (atyp === 1) host = [...(await read(4))].join(".");
      else if (atyp === 3) {
        const len = (await read(1))[0];
        host = (await read(len)).toString();
      } else throw new Error(`address type ${atyp} not supported`);
      const [hi, lo] = await read(2);
      const port = (hi << 8) | lo;
      if (cmd !== 1) throw new Error(`command ${cmd} not supported`);

      const { socket } = await SocksClient.createConnection({
        proxy: {
          host: up.hostname,
          port: Number(up.port),
          type: 5,
          userId: decodeURIComponent(up.username),
          password: decodeURIComponent(up.password)
        },
        command: "connect",
        destination: { host, port },
        timeout: 20000
      });

      reply(client, 0);
      if (read.rest().length) socket.write(read.rest());
      socket.on("error", () => client.destroy());
      client.pipe(socket).pipe(client);
    } catch (err) {
      console.error(`tunnel error: ${err.message}`);
      reply(client, 1);
      client.destroy();
    }
  })
  .listen(listenPort, "127.0.0.1", () =>
    console.log(
      `tunnel ${listenPort} -> ${up.hostname}:${up.port} auth=${up.username ? "on" : "off"}`
    )
  );
