import { createStore } from 'zustand/vanilla'
import type {} from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'
import cwdPersist from 'zustand-lib/cwdPersist'
import routers from './routers/store.ts'

// Node 主仓库。只有这里负责持久化。
export default createStore<ReturnType<typeof routers>>()(
  cwdPersist({ initializer: immer(routers) }),
)
