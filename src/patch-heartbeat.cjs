// Pehle patch-session.cjs chalao. App.jsx ke saath src folder mein rakho, phir chalao: node patch-heartbeat.cjs
const fs = require('fs'), path = require('path')
const file = path.join(__dirname, 'App.jsx')
const original = fs.readFileSync(file, 'utf8')
let code = original.replace(/\r\n/g, '\n')
const self = fs.readFileSync(__filename, 'utf8').replace(/\r\n/g, '\n')
const blocks = [...self.matchAll(/^@@FIND\n([\s\S]*?)\n@@NEW\n([\s\S]*?)\n@@END$/gm)]
blocks.forEach(([, find, next], i) => {
  if (code.split(find).length !== 2) throw new Error('Change ' + (i + 1) + ' match nahi hua. App.jsx me kuch nahi badla.')
  code = code.replace(find, () => next)
})
fs.writeFileSync(path.join(__dirname, 'App.before-heartbeat.jsx'), original)
fs.writeFileSync(file, code)
console.log('Ho gaya. Purani file: App.before-heartbeat.jsx')
/*
@@FIND
    const recordActivity = () => {
      const last = Number(localStorage.getItem(ADMIN_LAST_ACTIVITY_KEY) || 0)
      // 12 ghante baad wapas aane par pehla click timer reset na kare
      if (last && Date.now() - last >= ADMIN_IDLE_TIMEOUT_MS) return handleAdminLogout()
      localStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, String(Date.now()))
    }
@@NEW
    let lastPing = 0
    const recordActivity = () => {
      const last = Number(localStorage.getItem(ADMIN_LAST_ACTIVITY_KEY) || 0)
      // 12 ghante baad wapas aane par pehla click timer reset na kare
      if (last && Date.now() - last >= ADMIN_IDLE_TIMEOUT_MS) return handleAdminLogout()
      localStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, String(Date.now()))

      // server ka 12 ghante wala time bhi aage badhao (1 minute me max ek call)
      if (Date.now() - lastPing < 60000) return
      lastPing = Date.now()
      supabase.rpc('cricket_admin_is_valid', { p_token: adminToken }).then(({ data, error }) => {
        if (!error && data === false) handleAdminLogout()
      })
    }
@@END
*/