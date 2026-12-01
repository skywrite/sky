/**
 * Everyday shorthand a person types without thinking, which Harper's dictionary does not hold in lowercase.
 * It knows `OK`, `API` and `iPhone`, and marks `ok`, `api` and `iphone`; in a note or a chat those are not mistakes.
 * Found by asking Harper 3.2.0 about a few hundred common words and keeping the ones it marked.
 */
const CHAT =
  'ok lmk idk btw imo imho fyi tbd tba pls plz thx ty np bcc wip afaik iirc tldr fwiw ttyl brb omg wtf lol nvm rn tmrw'
const WRITING = 'etc eg ie fka diy faq rsvp ps dm dms gif gifs'
const WORK =
  'api apis ui ux url urls json yaml csv pdf html css cli sdk wysiwyg todo todos signup offboarding oauth sso saas crm ' +
  'kpi kpis okr okrs roi mvp poc qa devops ceo cfo cto hr pr vp svp evp mgmt reindex hotfix markdown frontmatter blockquote'
const THINGS =
  'wifi bluetooth iphone ipad macbook ios macos llm llms ai genai gpt ethereum stablecoin stablecoins defi nft nfts neobank'

export const EVERYDAY_WORDS: readonly string[] = `${CHAT} ${WRITING} ${WORK} ${THINGS}`.split(' ')
