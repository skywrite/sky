import { groupKey } from '#shared/models/Group/names.ts'
import type { Change } from '../../../../service/handler/people/groupAssistant.ts'
import { capitalize, isSelf, spokenPerson, type NameIndex } from './draft.ts'

function spokenLabel(clause: string) {
  if (/\bmentors?\b/i.test(clause)) return 'Mentors'
  if (/\bworks? (?:closely )?with\b/i.test(clause)) return 'Works with'
  if (/\bpartners? with\b/i.test(clause)) return 'Partners with'
  if (/\b(?:reports?|reporting|manages?|manager|managed)\b/i.test(clause)) return 'Manages'
  if (/\b(?:leads?|led by)\b/i.test(clause)) return 'Leads'
}

// A heading and roster can arrive in the same speech fragment, often without
// a verb or punctuation. Split on a known name only when there is evidence of a list.
function spokenHeading(clause: string, index: NameIndex) {
  clause = clause
    .replace(/^(?:i want|i'd like) (?:a |an |the )?(?:new )?group (?:called|named|for) /i, 'Name ')
    .replace(/^(?:make|create|build|start|set up) (?:a |the )?(?:new )?group for /i, 'Name ')
    .replace(/^(?:this is|it's|this will be|let's do|do) (?=(?:my|our) )/i, '')
  if (/^(?:the )?(?:name|title) of\b/i.test(clause)) return ''
  const explicit = /^(?:create|start|make|build|set up|name|call|rename) /i.test(clause)
  const [first] = clause.split(/[,:]/, 1)
  if (!explicit) {
    if (
      !/^(?:my|our) .+|^.+ (?:group|team)$/i.test(first) ||
      /^(?:add|remove|connect|put|include|invite) /i.test(first) ||
      /\b(?:reports?|manages?|under|mentors?|leads?|to|works?|for)\b/i.test(first) ||
      index.has(groupKey(first))
    )
      return clause
    clause = 'Name ' + clause
  }
  if (/\b(?:with|add|include|includes|including|invite|bring in|consisting of)\b/i.test(clause)) return clause
  const split = clause.match(/^([^,:]+?)(?:\s+(?:is|are|has)\s+|([,:])\s*)(.+)$/i)
  if (!split) return clause
  let heading = split[1]
  let roster = split[3]
  const firstWord = roster.split(/[\s,:]/)[0]
  if (split[2] !== ':' && explicit && !index.has(groupKey(firstWord))) return clause
  const trailing = heading.match(/^(.+ (?:my|our) .+) (\S+)$/i)
  if (trailing && index.has(groupKey(trailing[2]))) {
    heading = trailing[1]
    roster = trailing[2] + ', ' + roster
  }
  return heading + ' with ' + roster
}

/** Common commands are fast enough to preview on every word. Sky fills in less regular language while speech continues. */
export function commands(text: string, index: NameIndex) {
  const changes: Change[] = []
  let understood = true
  const strip = (s: string) =>
    s
      .trim()
      .replace(/^[,:"“' ]+|[,:”"' ]+$/g, '')
      .trim()
  function people(s: string, allowLink = false) {
    const names = strip(s)
      .replace(/^(?:(?:add|include|both|put|have|make|move|bring in|invite|please|also|and) )+/i, '')
      .replace(/ (?:to (?:the |our |this )?(?:team|group)|as well|please|too|etc|et cetera)$/i, '')
    if (/^(?:they|them|both|both of them|they both|the two of them|all of them)$/i.test(names)) return ['@recent']
    if (/^(everyone|everyone else|all|the rest)$/i.test(names)) return ['@all']
    const list = index.voice ? names.replace(/:\s+/g, ', ') : names
    return list.split(/\s*(?:[,&+;]|\band\b|\bplus\b)\s*/i).flatMap((raw) => {
      const name = spokenPerson(strip(raw).replace(/^(?:add |also |then |and )+/i, ''), index)
      if (
        !name ||
        /^(the|a|an|please|etc|et cetera|um|uh|and|to|with|add|then|also|now|make|have|both|group|team)$/i.test(name)
      )
        return []
      if (isSelf(name) || index.has(groupKey(name)) || (allowLink && /^[\w-]+\/[^\n]+$/.test(name))) return [name]
      const words = name.split(/\s+/)
      if (words.every((n) => index.has(groupKey(n)))) return words
      if (
        words.length > 4 ||
        !/^[-\p{L}\p{M}' .]+$/u.test(name) ||
        /\b(should|reports?|reporting|works|manages?|manager|would|is|are|create|put|them|who|for|to|under|with|can|new|as|have|person|some|instead|our|also|then|lead|that|me|on|their|all|in)\b/i.test(
          name,
        )
      ) {
        understood = false
        return []
      }
      return [name]
    })
  }
  const raw = text
    .normalize('NFC')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?:,? +)(?:(?:and|then|so) +)?we(?:'ll| will| are going to|'re going to)?$/i, '')
    // Keep repeated introductions in the same sentence together so "they" means the whole list.
    .replace(/[^.!?;]+/g, (sentence) => {
      let first = true
      return sentence.replace(
        /(?:^|[,\s]+)(?:(?:and|then|so|also|okay|now)[, ]+)*(?:we(?:'ll| will| should| can| are going to|'re going to)? (?:have|include|add|need|want)|there(?:'s| is| will be)|let's (?:have|include|add)|i(?:'ll| will)? (?:have|want to add))\b/gi,
        () => {
          if (!first) return ','
          first = false
          return '. Add'
        },
      )
    })
    .replace(
      /(?:,?\s+(?:(?:and )?then|next|and|now|also)\s+|,\s*)(?=(?:add|put|make|set|connect|include|remove|move|have|invite|link|drop|rename|bring in|they |both |undo|redo)\b)/gi,
      '. ',
    )
  for (let clause of raw
    .split(/[.;!?\n]+/)
    .map(strip)
    .filter(Boolean)) {
    clause = clause.replace(
      /^(?:(?:hey sky|sky|okay|ok|so|then|now|next|and|actually|please|also|sorry|no|can you|could you|let's|let us|i want to)[, ]+)+/i,
      '',
    )
    if (/^(?:team|group|add|include|we|we will|we'll|so|um|uh|and|then)$/i.test(clause)) continue
    // Speakers frequently introduce the group as a heading, with the list in the same breath.
    clause = clause
      .replace(
        /^(?:(?:the )?(?:name|title) of (?:the |this |my |our )?(?:group|team)|(?:(?:the|this|my|our) )?(?:group|team)(?:'s)?(?: name| title)?)(?:'s| (?:is|will be|should be|is going to be)(?: (?:called|named))?|[:,])\s*[:,"“]?\s*/i,
        'Name ',
      )
      .replace(/^(?:this (?:one|group|team) (?:is )?|it (?:is )?)(?:called|named) /i, 'Name ')
      .replace(/^(?:i'd like to|we're going to|i'm going to|i want to|i wanna) /i, '')
      .replace(
        /^(?:create|start|make|build|set up) (?:a |the )?(?:new )?(?:group|team) (?:with|including|consisting of|and add)(?: |$)/i,
        'Add ',
      )
    if (index.voice) {
      // A relationship can introduce a member in the same breath as the roster.
      // Wait for the name before interpreting the introduction as a heading.
      clause = clause.replace(
        /\bmy (?:brother|sister|wife|husband|partner|daughter|son|mother|father|mom|dad|cousin|friend|colleague|manager)(?:,? ([\p{L}\p{M}'-]+)|$)/giu,
        (phrase, first) => (!first ? '' : index.has(groupKey(first)) ? first : phrase),
      )
      clause = spokenHeading(clause, index)
    }
    clause = clause.replace(
      /^(?:it|(?:the|this) (?:group|team))(?:'ll| (?:will|should|is going to))? (?:include|includes|have|has|consists? of) /i,
      'Add ',
    )
    const node = clause.match(
      /^(?:add|create|place)\s+(?:a |an )?(?:node|card|role|concept|link)(?: called| named| for)?\s+(.+)$/i,
    )
    if (node) {
      changes.push({ action: 'node', names: [strip(node[1])] })
      continue
    }
    const title = clause.match(
      /^(?:create|start|make|build|set up|name|call|rename)\s+(?:(?:it|this|a|an|the|new|group|team called|team named|called|named|to)\s+)*(.+?)(?:[, ]+(?:and )?(?:with|add|include|includes|including|invite|bring in|consisting of)\s+(.+))?$/i,
    )
    if (title && !/\b(reports?|under|manager|lead|leader|mentor|boss|top|direct|into|for)\b/i.test(title[1])) {
      const name = strip(title[1])
        .replace(/^(?:called |named |the |new |group |a |it |to |of )+/i, '')
        .replace(/(?:\s+(?:so|and|then|now|with|we|we'll))+$/i, '')
        .replace(/[:,]\s*(?:add|include|invite|bring in)$/i, '')
        .replace(/\s+group$/i, '')
        .trim()
      if (name && !/^(?:a|new|the|called|it|my|our|group|team|a new group)$/i.test(name))
        changes.push({ action: 'name', names: [capitalize(name)] })
      if (!title[2]) continue
      clause = 'Add ' + title[2]
    }
    if (/^(undo|scratch|take back)( that| the last (change|step)| it)?$/i.test(clause)) {
      changes.push({ action: 'undo', names: [] })
      continue
    }
    if (/^redo( that)?$/i.test(clause)) {
      changes.push({ action: 'redo', names: [] })
      continue
    }
    if (/^(arrange|auto.arrange|tidy up|tidy|organize|lay out)( (the |this )?(canvas|group|team))?$/i.test(clause)) {
      changes.push({ action: 'arrange', names: [] })
      continue
    }
    const labelled = clause.match(/\s+(?:(?:with (?:the )?label|label(?:led|ed)?(?: it)?|called)\s+)(.+)$/i)
    if (labelled) clause = clause.slice(0, labelled.index).replace(/(?:,? and|,)$/i, '')
    const reports = clause.match(
      /^(.*?)\s+(?:(?:should|will|now|both|all|to|directly|are|is|can|each) )*(?:reports?(?:ing)? (?:directly )?to|under|below|report into|answer to|work for|sit under|go under|work under|managed by|led by|(?:a |the )?(?:child|children|kids?) of)\s+(.+)$/i,
    )
    const leads = clause.match(
      /^(.+?)\s+(?:manages?|leads?|oversees?|is (?:the )?(?:manager|boss|lead) (?:of|for)|is above|(?:is|are) (?:the |a )?parents? of)\s+(.+)$/i,
    )
    const pair =
      clause.match(/^(?:connect|link|pair|disconnect|unlink)\s+(.+?)\s+(?:to|and|with|from)\s+(.+)$/i) ??
      clause.match(/^(.+?)\s+(?:works? (?:closely )?with|partners? with|mentors?|points? to)\s+(.+)$/i)
    const relation = reports ?? leads ?? pair
    if (relation) {
      let subjects = people(relation[1], true)
      // Dictation may join two sentences with a comma or no punctuation.
      // In “add A and B, B reports to A”, only the repeated B starts the link.
      if (index.voice && subjects.length > 1 && /^(?:add|include|invite|bring in) /i.test(clause)) {
        const keys = subjects.map(groupKey)
        const repeat = keys.findIndex((key, i) => keys.indexOf(key) < i)
        if (repeat > 0) {
          changes.push({ action: 'add', names: subjects.slice(0, repeat) })
          subjects = subjects.slice(repeat)
        } else {
          changes.push({ action: 'add', names: subjects })
          const other = groupKey(relation[2])
          subjects = subjects.filter((n) => groupKey(n) !== other)
        }
      }
      const names =
        leads && /^(?:(?:our|the|this|my) )?(?:group|team)$/i.test(leads[2])
          ? ['@roots']
          : leads
            ? people(relation[2], true)
            : subjects
      const targets = leads ? subjects : people(relation[2], true)
      const action = pair
        ? /^(?:disconnect|unlink)\b/i.test(clause)
          ? 'disconnect'
          : /\b(?:mentors?|points? to)\b/i.test(clause)
            ? 'directional'
            : 'association'
        : 'hierarchy'
      const label = labelled ? strip(labelled[1]) : spokenLabel(clause)
      if (
        names.length &&
        targets.length &&
        targets.every((n) => !n.startsWith('@')) &&
        (action === 'hierarchy' || targets.length === 1)
      )
        for (const target of targets) changes.push({ action, names, target, ...(label && { label }) })
      else understood = false
      continue
    }
    const remove = clause.match(
      /^(?:remove|take out|drop|forget|delete)\s+(.+?)(?:\s+from (?:the |this )?(?:team|group))?$/i,
    )
    const names = people(remove ? remove[1] : clause, !!remove)
    if (
      names.length &&
      !names.some((n) => n.startsWith('@')) &&
      (remove ||
        /^(?:add|include|bring in|invite|put)\s/i.test(clause) ||
        names.every((n) => isSelf(n) || index.has(groupKey(n))))
    )
      changes.push({ action: remove ? 'remove' : 'add', names })
    else understood = false
  }
  return { changes, understood: understood && !!changes.length }
}
