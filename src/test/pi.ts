/** One scripted Anthropic tool call for a real Pi SDK session. */
export function piCall(id: string, name: string, input: unknown, model = 'claude-opus-5-5') {
  const usage = { input_tokens: 18, output_tokens: 7 }
  const events = [
    { type: 'message_start', message: { type: 'message', id: 'msg_1', role: 'assistant', content: [], model, usage } },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', name, id, input: {} },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ]
  return new Response(
    events.map((item) => 'event: ' + item.type + '\ndata: ' + JSON.stringify(item) + '\n\n').join(''),
    {
      headers: { 'content-type': 'text/event-stream' },
    },
  )
}

/** One scripted Anthropic assistant text reply that ends a real Pi SDK session. */
export function piText(text: string, model = 'claude-opus-5-5') {
  const usage = { input_tokens: 18, output_tokens: 7 }
  const events = [
    { type: 'message_start', message: { type: 'message', id: 'msg_2', role: 'assistant', content: [], model, usage } },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ]
  return new Response(
    events.map((item) => 'event: ' + item.type + '\ndata: ' + JSON.stringify(item) + '\n\n').join(''),
    {
      headers: { 'content-type': 'text/event-stream' },
    },
  )
}
