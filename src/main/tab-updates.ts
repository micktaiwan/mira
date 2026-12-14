// Each window batches noisy page events independently. Structural changes send
// a full snapshot and supersede every pending patch, even across a tab move.
export class TabUpdates {
  private pending = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly delay: number) {}

  queue(id: string, immediate: boolean, send: (ids: Set<string>) => void): void {
    if (immediate) {
      this.pending.delete(id)
      send(new Set([id]))
      return
    }
    this.pending.add(id)
    if (this.timer) return
    this.timer = setTimeout(() => {
      const ids = this.pending
      this.pending = new Set()
      this.timer = null
      if (ids.size) send(ids)
    }, this.delay)
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.pending.clear()
  }
}
