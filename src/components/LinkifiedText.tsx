// Only http(s) and www. addresses become links, so javascript: and other
// schemes stay plain text.
const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"«»]+/gi
const TRAILING = /[.,!?;:'"…]+$/

/** Drops punctuation that ends a sentence rather than the address. */
function trimUrl(raw: string) {
  let url = raw.replace(TRAILING, '')
  while (url.endsWith(')') && url.split('(').length < url.split(')').length) {
    url = url.slice(0, -1).replace(TRAILING, '')
  }
  return url
}

/** Message text with http(s) and www. addresses rendered as links. */
export default function LinkifiedText({ text }: { text: string }) {
  const parts: React.ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index
    const url = trimUrl(match[0])
    if (/^(?:https?:\/\/|www\.)$/i.test(url)) continue
    if (start > last) parts.push(text.slice(last, start))
    const href = /^https?:\/\//i.test(url) ? url : 'https://' + url
    parts.push(
      <a key={start} href={href} target="_blank" rel="noopener noreferrer">
        {url}
      </a>,
    )
    last = start + url.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}
