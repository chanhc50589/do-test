const DEFAULT_WAIT_MS = 10_000;

export default {
  async fetch(request, env) {
    let setting;
    try{ setting = await env.CONSOLE.getSetting("do-test"); }
    catch(e){ console.error(`getSetting: ${e.message}`); }
    if(!setting) return new Response("Invalid setting", { status: 404 });

    const url = new URL(request.url);
    const job = env.CRAWLER.get(env.CRAWLER.idFromName("crawler"));

    if (url.pathname === "/run") {
      if(!setting.enableRun) return new Response("/run is not available", { status: 404 });

      const inputUrl = url.searchParams.get("url") || "https://example.com";
      const startIdx = Number(url.searchParams.get("start") ?? 1);
      const endIdx = Number(url.searchParams.get("end") ?? 2);
      const inputDateRange = Number(url.searchParams.get("range") ?? 1);

      return job.fetch("https://crawler/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ inputUrl, startIdx, endIdx, inputDateRange }),
      });
    }

    if (url.pathname === "/cancel") {
      if(!setting.enableCancel) return new Response("/cancel is not available", { status: 404 });

      const clear = url.searchParams.get("clear") === "1";

      return job.fetch(`https://crawler/cancel?clear=${clear ? "1" : "0"}`, {
        method: "POST",
      });
    }

    if (url.pathname === "/read") {
      if(!setting.enableRead) return new Response("/read is not available", { status: 404 });
      return job.fetch("https://crawler/read");
    }

    if (url.pathname === "/status") {
      return job.fetch("https://crawler/status");
    }

    if (url.pathname === "/ok") {
      return job.fetch("https://crawler/ok");
    }

    return new Response("Not found", { status: 404 });
  },

  async scheduled(event, env) {
    let setting;
    try{ setting = await env.CONSOLE.getSetting("do-test"); }
    catch(e){ console.error(`cron getSetting: ${e.message}`); }
    if(!setting){ console.error("cron: Invalid setting"); return; }
    if(!setting.enableRun){ console.error("cron: /run is not available"); return; }
    if(!setting.enableProtection){
	const date = new Date().toLocaleString("en-US", { timeZone: "Asia/Hong_Kong" } );
	if(!date.match(/0:00:00 AM$/i)){ console.error('cron-protection. turn it off to continue.'); return; }
    }

    const job = env.CRAWLER.get(env.CRAWLER.idFromName("crawler"));

    // Starts the job and returns without waiting for all pages.
    await job.fetch("https://crawler/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        inputUrl: "https://example.com",
        startIdx: 1,
        endIdx: 2,
	inputDateRange: 1
      }),
    });
  },
};

export class CrawlerCoordinator {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.controller = null;
    this.running = false;
    this.clearRequested = false;
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/run" && request.method === "POST") {
      if (this.running) {
        return Response.json(
          { error: "A crawl is already running" },
          { status: 409 },
        );
      }

      const params = await request.json();
      const { inputUrl, startIdx, endIdx, inputDateRange } = params;

      if (
        !Number.isInteger(startIdx) ||
        !Number.isInteger(endIdx) ||
        startIdx < 0 ||
        endIdx < startIdx ||
        inputDateRange <= 0 ||
        inputDateRange > 31
      ) {
        return Response.json({ error: "Invalid range" }, { status: 400 });
      }

      let base;
      try {
        base = new URL(inputUrl);
      } catch {
        return Response.json({ error: "Invalid URL" }, { status: 400 });
      }

      if (base.protocol !== "https:" || base.hostname !== "example.com") {
        return Response.json(
          { error: "Only https://example.com URLs are allowed" },
          { status: 400 },
        );
      }

      this.controller = new AbortController();
      this.running = true;
      this.clearRequested = false;

      // Start work without holding the /run response open.
      this.ctx.waitUntil(
        this.TaskA({
          inputUrl: base.origin,
          startIdx,
          endIdx,
          inputDateRange,
          signal: this.controller.signal,
        }),
      );

      const date = new Date().toLocaleString("en-US", { timeZone: "Asia/Hong_Kong" } );
      await this.ctx.storage.put("status", `started at ${date}`);
      return Response.json({ started: true, date: date }, { status: 202 });
    }

    if (url.pathname === "/cancel" && request.method === "POST") {
      const clear = url.searchParams.get("clear") === "1";

      if (clear) {
        this.clearRequested = true;
      }

      this.controller?.abort();

      const date = new Date().toLocaleString("en-US", { timeZone: "Asia/Hong_Kong" } );
      await this.ctx.storage.put("status", `cancelled at ${date}`);
      await this.ctx.storage.put("service_status", `cancelled at ${date}`);

      if (clear) {
        await this.ctx.storage.delete("pages");
        return new Response(null, { status: 204 });
      }

      return Response.json({ status: this.running ? "cancelling" : "job done already" });
    }

    if (url.pathname === "/read") {
	  const status = (await this.ctx.storage.get("status")) ?? "not started";
	  const pages = (await this.ctx.storage.get("pages")) ?? [];

	  return Response.json({ status, pages });
    }

    if (url.pathname === "/status") {
	  const status = (await this.ctx.storage.get("status")) ?? "not started";
	  const service_status = (await this.ctx.storage.get("service_status")) ?? "not started";

	  return Response.json({ status, service_status });
    }

    if (url.pathname === "/ok") {
	  const available = await this.env.INTERNAL_SVC1.isAvailable();
	  if(!available) return new Repsonse(`internal service error`);
	  return Response.json(available);
    }

    return new Response("Not found", { status: 404 });
  }

  async TaskA({ inputUrl, startIdx, endIdx, inputDateRange, cursor, signal }) {
console.log(`debug 1`)
    const apiToken = await this.env.INTERNAL_SVC1.returnApiToken();
    if(!apiToken){ console.error(`!api Token`); throw new TypeError("!api Token"); }
console.log(`debug 2`)
    const pages = (await this.ctx.storage.get("pages")) ?? [];
    let pageIndex = cursor == null ? startIdx : Number(cursor);
console.log(`debug 3`)
    let targetDate = null;
    let currHKT = new Date(new Date().getTime({ timeZone: "Asia/Hong_Kong" }));
    if(inputDateRange) targetDate = currHKT.setHours(-24 * inputDateRange);
console.log(`debug 4`)
    try {
      while (pageIndex < endIdx) {
        signal.throwIfAborted();

        const payload = await this.env.INTERNAL_SVC1.runService(inputUrl, pageIndex, targetDate, inputDateRange);

        signal.throwIfAborted(); // stops here if cancellation happened during the RPC
console.log(`debug 5`)
        // Keep each successfully collected page, so /cancel?clear=0 can return it.
	currHKT = new Date(new Date().getTime({ timeZone: "Asia/Hong_Kong" }));
	const date = currHKT.toLocaleString('en-US');

	const service_status = { page: pageIndex, service_status: payload.status, lastUpdate: date };
	await this.ctx.storage.put("service_status", service_status);
console.log(`debug 6`)
	if(payload.error) console.error(`page error: ${pageIndex}`)
	if(payload.data){
		pages.push([ pageIndex, date, payload.data ]);
		await this.ctx.storage.put("pages", pages);
	}
	if(payload.status === 'end') break;
console.log(`debug 7`)
        // The wait is also cancelable.
        await scheduler.wait(DEFAULT_WAIT_MS, { signal });

        pageIndex++;
      }
console.log(`debug 8`)
      await this.ctx.storage.put("status", `completed with page: ${pageIndex}`);
      return pages;
    } catch (error) {
      if (error?.name === "AbortError") {
        await this.ctx.storage.put("status", "cancelled");
      } else {
        console.error(error?.message ?? error);
        await this.ctx.storage.put("status", `failed: ${error.message}`);
      }

      if (this.clearRequested) {
        await this.ctx.storage.delete("pages");
        await this.ctx.storage.delete("status");
        await this.ctx.storage.delete("service_status");
      }

      return pages;
    } finally {
      this.running = false;
      this.controller = null;
    }
  }
}
