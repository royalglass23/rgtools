import { EmailMessage } from 'cloudflare:email'
import { probeScheduled } from './probes.mjs'
import { makeRuntime } from './runtime.mjs'

const { worker, Monitor } = makeRuntime({
  probes: probeScheduled,
  mail: async (env, { from, to, raw }) => {
    await env.ALERT_EMAIL.send(new EmailMessage(from, to, raw))
  },
})

export { Monitor }
export default worker
