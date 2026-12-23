import * as cheerio from 'cheerio'

// Deepest markup kept in a post body. Real bodies reach about 10 levels; text
// extraction in cheerio 1.2.0 (domutils 3) recurses once per level and overflows
// the stack at a few thousand, which failed the whole run.
export const MAX_NESTING = 200

// All text below a node, collected without recursion.
function textBelow(node) {
  let text = ''
  const rest = [...node.children].reverse()
  while (rest.length) {
    const next = rest.pop()
    if (next.type === 'text') text += next.data
    else if (next.children) for (let i = next.children.length - 1; i >= 0; i--) rest.push(next.children[i])
  }
  return text
}

// cheerio.load for the body of ONE post. An element MAX_NESTING levels down keeps
// the text below it and loses the markup, so a hostile post cannot fail the run.
// Not for a whole page: markup left open in one post can hold the posts after it,
// and flattening it would hide them from the scan (they would be pruned).
export function loadPostHtml(html) {
  const $ = cheerio.load(html)
  let flattened = 0
  const open = [[$.root()[0], 0]]
  while (open.length) {
    const [node, depth] = open.pop()
    if (depth < MAX_NESTING) {
      for (const child of node.children) if (child.children) open.push([child, depth + 1])
    } else if (node.children.some(child => child.children)) {
      $(node).text(textBelow(node))
      flattened++
    }
  }
  if (flattened) console.log(`::warning::Markup nested deeper than ${MAX_NESTING} levels was reduced to text in ${flattened} place(s)`)
  return $
}
