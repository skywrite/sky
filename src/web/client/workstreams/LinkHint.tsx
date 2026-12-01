export function LinkHint({ overTarget }: { overTarget: boolean }) {
  return (
    <div className="sky-workstreams-link-hint" role="status">
      {overTarget ? 'Release to choose how these projects relate' : 'Drop on another project · Esc to cancel'}
    </div>
  )
}
