import { Button, type ButtonProps } from '@mantine/core'
import type { ComponentPropsWithoutRef } from 'react'

/** The button on a row or beside a line. All of them look the same: quiet, and plainly a button. */
export function Quiet({
  small,
  ...rest
}: { small?: boolean } & ButtonProps & Omit<ComponentPropsWithoutRef<'button'>, keyof ButtonProps>) {
  return <Button variant="light" color="gray" size={small ? 'compact-sm' : 'sm'} className="sky-ny-btn" {...rest} />
}
