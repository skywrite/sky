export function Pulse({ active = false }) {
  return (
    <span className={'pulse ' + (active ? 'active' : '')} aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
    </span>
  )
}
