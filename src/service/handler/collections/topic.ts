// A noun alone is a topic, even if a highly ranked series, project or person contains it.
// Leave explicit source, date and relationship constraints to the query planner.
export function broadTopic(request: string) {
  const topic = request
    .trim()
    .replace(/^(?:show me|find|get|collect|give me)\s+/i, '')
    .replace(/^(?:all(?:\s+(?:the|my|our))?|everything|anything|every)\s+/i, '')
    .replace(/^(?:documents?|files?|material|items?|things?|information)\s+(?=about |on |for |related to )/i, '')
    .replace(/^(?:about|on|for|related to|regarding)\s+/i, '')
    .trim()
  if (!/^[\p{L}\p{N}][\p{L}\p{N}\s_-]*$/u.test(topic) || topic.split(/\s+/).length > 6) return
  if (
    /\b(?:all|everything|anything|every|the|where|who|with|from|to|by|in|on|about|of|for|and|or|not|except|only|exclude|without|since|after|before|through|between|last|recent|today|yesterday|this|past|during|mention\w*|discuss\w*|tagged|related|involving|20\d\d)\b/i.test(
      topic,
    )
  )
    return
  if (
    /\b(?:series|weekly|weeklies|daily|monthly|slack|people|tracking|library|(?:meeting|call|sync|standup|message|email|post|channel|tag|project|video|transcript|recording|chat|journal|note|goal|decision|idea|streak|day|place|person|org|organization|group|document|file|recap)s?)\b/i.test(
      topic,
    )
  )
    return
  return topic
}
