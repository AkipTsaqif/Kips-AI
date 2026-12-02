export function shouldExpire(state: { deadline: string; fired: boolean }, deadline: string, now: number): boolean {
  if (state.deadline !== deadline) {
    state.deadline = deadline;
    state.fired = false;
  }
  const time = Date.parse(deadline);
  if (!Number.isFinite(time) || now < time || state.fired) return false;
  state.fired = true;
  return true;
}
