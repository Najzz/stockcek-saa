// Only expose the public Supabase browser configuration, never server keys.
function publicKey(value) {
  if (/^sb_publishable_[a-zA-Z0-9_-]+$/.test(value)) return true;
  if (!/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) return false;
  try {
    return JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString('utf8')).role === 'anon';
  } catch { return false; }
}

export default async function handler(req) {
  const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  if(req.method!=='GET') return reply({error:'Metode tidak didukung.'},405);
  const key=(process.env.SUPABASE_ANON_KEY||'').trim();
  const url=(process.env.SUPABASE_URL||'').trim();
  if(!/^https:\/\/[a-zA-Z0-9.-]+\/?$/.test(url)||!publicKey(key))
    return reply({error:'Periksa SUPABASE_URL dan SUPABASE_ANON_KEY di Netlify. Gunakan kunci publishable atau anon.'},503);
  return reply({url:url.replace(/\/$/,''),key});
}
