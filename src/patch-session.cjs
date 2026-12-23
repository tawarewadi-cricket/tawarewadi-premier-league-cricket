// App.jsx ke saath src folder mein rakho, phir chalao: node patch-session.cjs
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
// admin token ab localStorage me, taaki tab band karne par bhi session rahe
code = code.replaceAll('sessionStorage', 'localStorage')
fs.writeFileSync(path.join(__dirname, 'App.before-session.jsx'), original)
fs.writeFileSync(file, code)
console.log('Ho gaya. Purani file: App.before-session.jsx')
/*
@@FIND
          if (!lastActivity) localStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, String(Date.now()))
@@NEW
          localStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, String(Date.now()))
@@END
@@FIND
      } catch {
        sessionStorage.removeItem(ADMIN_SESSION_KEY)
        localStorage.removeItem(ADMIN_LAST_ACTIVITY_KEY)
      } finally {
@@NEW
      } catch {
        // network error par session mat hatao, agle refresh par dobara check hoga
      } finally {
@@END
@@FIND
    if (!adminToken || activePage !== 'Admin') return undefined
@@NEW
    if (!adminToken) return undefined
@@END
@@FIND
    const recordActivity = () => {
      localStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, String(Date.now()))
    }
@@NEW
    const recordActivity = () => {
      const last = Number(localStorage.getItem(ADMIN_LAST_ACTIVITY_KEY) || 0)
      // 12 ghante baad wapas aane par pehla click timer reset na kare
      if (last && Date.now() - last >= ADMIN_IDLE_TIMEOUT_MS) return handleAdminLogout()
      localStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, String(Date.now()))
    }
@@END
@@FIND
    const activityEvents = ['pointerdown', 'keydown', 'input', 'change', 'touchstart']
@@NEW
    const activityEvents = ['pointerdown', 'keydown', 'input', 'change', 'touchstart', 'scroll']
@@END
@@FIND
  }, [adminToken, activePage])
@@NEW
  }, [adminToken])
@@END
*/