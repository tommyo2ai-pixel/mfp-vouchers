// Stand-in for docs/lib/supabase.js, used only by the tests. It keeps nothing itself:
// every request goes to the made-up server in standin.js on this computer.
window.supabase = { createClient(url, key, options){
  const slot = options.auth.storageKey;
  const call = async body => (await fetch("/standin", { method:"POST", body:JSON.stringify(body) })).json();
  const session = () => JSON.parse(localStorage.getItem(slot) || "null");
  const toB64 = b => new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result.split(",")[1]); r.readAsDataURL(b); });
  function from(table){
    const q = { table, op:"select", filters:[] };
    const api = {
      select(){ return api; }, order(){ return api; }, limit(){ return api; },
      eq(col, val){ q.filters.push(["eq", col, val]); return api; },
      gt(col, val){ q.filters.push(["gt", col, val]); return api; },
      single(){ q.one = true; return api; }, maybeSingle(){ q.one = true; return api; },
      insert(values){ q.op = "insert"; q.values = values; return api; },
      update(values){ q.op = "update"; q.values = values; return api; },
      upsert(values){ q.op = "upsert"; q.values = values; return api; },
      then(ok, bad){ return call({ ...q, user: session() && session().user.id }).then(ok, bad); },
    };
    return api;
  }
  return {
    from,
    rpc: async name => call({ op:"rpc", name }),
    auth: {
      getSession: async () => ({ data:{ session: session() } }),
      async signInWithPassword({ email, password }){
        const r = await call({ op:"login", email, password });
        if(r.data) localStorage.setItem(slot, JSON.stringify(r.data));
        return r;
      },
      signOut: async () => { localStorage.removeItem(slot); return {}; },
      updateUser: async () => ({}),
    },
    storage: { from: () => ({
      upload: async (id, blob, o) => call({ op:"upload", id, type:o.contentType, b64: await toB64(blob) }),
      async download(id){
        const r = await call({ op:"download", id });
        if(!r.data) return r;
        return { data: await (await fetch(`data:${r.data.type};base64,${r.data.b64}`)).blob() };
      },
      remove: async ids => call({ op:"remove", ids }),
      list: async () => ({ data:[] }),
    }) },
  };
} };
