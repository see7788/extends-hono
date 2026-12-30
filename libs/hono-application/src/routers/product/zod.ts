import { z } from 'zod'

export default z.object({
  id: z.uuid(),
  categoryId: z.uuid(),
  name: z.string().trim().min(1),
})
