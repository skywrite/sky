import { Badge, Drawer, Stack, Text } from '@mantine/core'
import type { ViewInspectorDetail } from '#lib/views/schema.ts'

export function ViewInspectorDrawer({ detail, onClose }: { detail: ViewInspectorDetail | null; onClose: () => void }) {
  return (
    <Drawer
      opened={detail !== null}
      onClose={onClose}
      position="right"
      size="sm"
      zIndex={350}
      title={detail ? detail.title : 'Details'}
    >
      {detail && (
        <Stack gap="md" data-sky-view-inspector="open">
          <div>
            <Text size="xs" c="dimmed" tt="uppercase" fw={600} style={{ letterSpacing: '0.04em' }}>
              Value
            </Text>
            <div className="sky-view-inspector-val">{detail.value}</div>
            {detail.summary && (
              <Text size="sm" c="dimmed" mt={4}>
                {detail.summary}
              </Text>
            )}
          </div>

          {detail.formula && (
            <div className="sky-view-inspector-block">
              <Text size="xs" c="dimmed" tt="uppercase" fw={600} mb={4}>
                Calculation
              </Text>
              <Text size="sm" fw={500} style={{ lineHeight: 1.5 }}>
                {detail.formula}
              </Text>
            </div>
          )}

          {detail.diff && (
            <div className="sky-view-inspector-block sky-view-inspector-diff">
              <Badge variant="light" color="orange" size="xs" mb={6}>
                What changed
              </Badge>
              <Text size="sm" fw={600}>
                {detail.diff.label}
              </Text>
              <div className="sky-view-inspector-diff-row">
                <span className="sky-view-diff-before">{detail.diff.before}</span>
                <span>→</span>
                <span className="sky-view-diff-after">{detail.diff.after}</span>
              </div>
              {detail.diff.note && (
                <Text size="xs" c="dimmed" mt={4}>
                  {detail.diff.note}
                </Text>
              )}
            </div>
          )}

          {(detail.source || detail.checkedAt) && (
            <div className="sky-view-inspector-meta">
              {detail.source && (
                <div>
                  <span>Source</span>
                  <strong>{detail.source}</strong>
                </div>
              )}
              {detail.checkedAt && (
                <div>
                  <span>Last checked</span>
                  <strong>{detail.checkedAt}</strong>
                </div>
              )}
            </div>
          )}
        </Stack>
      )}
    </Drawer>
  )
}
