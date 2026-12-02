const integerFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
export function formatInteger(value: number) { return integerFormatter.format(value); }
export function formatIdr(value: number) { return `Rp ${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)}`; }
export function formatCredits(value: string) {
  const match = /^(-?)(\d+)(\.\d+)?(?![\s\S])/.exec(value);
  if (!match) return value;
  return match[1] + match[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (match[3] ?? '');
}
export function formatDate(iso: string) {
  const date = new Date(iso);
  return isNaN(date.getTime()) ? 'Unavailable' : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}
export function formatDateTitle(iso: string) {
  const date = new Date(iso);
  return isNaN(date.getTime()) ? 'Unavailable' : date.toLocaleString();
}
export function truncateMiddle(value: string, length: number) {
  if (value.length <= length) return value;
  if (length <= 1) return length === 1 ? '…' : '';
  const left = Math.ceil((length - 1) / 2), right = Math.floor((length - 1) / 2);
  return value.slice(0, left) + '…' + (right ? value.slice(-right) : '');
}
