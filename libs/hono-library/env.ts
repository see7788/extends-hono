import type { z } from 'zod'
import type model from './routers/category/zod'

type Category = z.infer<typeof model>

// 宿主提供数据操作，路由通过 c.env.category 访问。
export default interface Env {
  Bindings: {
    category: {
      list(): Category[] | Promise<Category[]>
      create(data: Omit<Category, 'id'>): Category | Promise<Category>
    }
  }
}
