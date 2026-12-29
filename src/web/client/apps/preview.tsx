import '@mantine/core/styles.css'
import '../shell/tokens.css'
import { MantineProvider } from '@mantine/core'
import { createRoot } from 'react-dom/client'
import { skyTheme } from '../shell/theme.ts'
import { AppDetail } from './AppDetail.tsx'

// Standalone entry point for the coding harness. Playwright supplies all data, including fake receipts.
const slug = location.pathname.substring(1)
createRoot(document.getElementById('root')!).render(
  <MantineProvider theme={skyTheme}>
    <AppDetail
      slug={slug}
      ownerKey="preview"
      ownerName="Preview"
      backHref="/"
      backLabel="Apps"
      navigate={() => {}}
      onTitleChange={(title) => {
        document.title = title ?? 'App Preview'
      }}
    />
  </MantineProvider>,
)
