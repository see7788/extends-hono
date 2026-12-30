import { z } from 'zod'

export default z.object({
  health: z.strictObject({ ok: z.boolean() }),
}).strict()
