import type { Dirent } from 'node:fs'
import * as path from 'node:path'
import { notebookDirs } from './notebookDirs.ts'

export type NotebookScope = 'self' | 'owner'

/** Only omission defaults to self. A misspelled scope must never select another notebook. */
export function parseNotebookScope(value: unknown): NotebookScope | undefined {
  if (value === undefined || value === 'self') return 'self'
  if (value === 'owner') return 'owner'
  return undefined
}

/** These are the paths a notebook reader needs. Local settings and application state belong to the installation. */
export function notebookPaths(scope: NotebookScope, DIR_BASE: string, DIR_USER_DATA: string) {
  const dir = (name: string) => path.join(DIR_BASE, name)
  const DIR_AI = dir('ai')
  const DIR_DECISIONS = dir('decisions')
  const DIR_GOALS = dir('goals')
  const DIR_GROUPS = dir('groups')
  const DIR_IDEAS = dir('ideas')
  const DIR_LIBRARY = dir('library')
  const DIR_ME = dir('me')
  const DIR_ORGS = dir('orgs')
  const DIR_PEOPLE = dir('people')
  const DIR_PEOPLE_OLD = dir('people-old')
  const DIR_PLACES = dir('places')
  const DIR_PROJECTS = dir('projects')
  const DIR_STREAKS = dir('streaks')
  const DIR_TIME = dir('time')
  const DIR_TRACKING = dir('tracking')
  const DIR_FILES = path.join(DIR_USER_DATA, 'files')
  // Keep scanner order. In particular orgs must load before projects.
  const named = [
    DIR_AI,
    DIR_DECISIONS,
    DIR_GOALS,
    DIR_GROUPS,
    DIR_IDEAS,
    DIR_LIBRARY,
    DIR_ME,
    DIR_ORGS,
    DIR_PEOPLE,
    DIR_PEOPLE_OLD,
    DIR_PLACES,
    DIR_PROJECTS,
    DIR_STREAKS,
    DIR_TIME,
    DIR_TRACKING,
  ]
  // A slow mount can supply one asynchronous directory listing for discovery and indexing.
  function markdownDirs(listing?: Dirent[]) {
    const dirs = notebookDirs(DIR_BASE, named, listing)
    return scope === 'self'
      ? dirs
      : dirs.filter((folder) => !['data', 'datasets', 'state'].includes(path.basename(folder).toLowerCase()))
  }
  return {
    scope,
    markdownDirs,
    DIR_BASE,
    DIR_USER_DATA,
    DIR_AI,
    DIR_DECISIONS,
    DIR_GOALS,
    DIR_GROUPS,
    DIR_IDEAS,
    DIR_LIBRARY,
    DIR_ME,
    DIR_ORGS,
    DIR_PEOPLE,
    DIR_PEOPLE_OLD,
    DIR_PLACES,
    DIR_PROJECTS,
    DIR_STREAKS,
    DIR_TIME,
    DIR_TRACKING,
    FILE_ABOUT_ME: path.join(DIR_ME, 'about.md'),
    FILE_SOUL: path.join(DIR_ME, 'soul.md'),
    DIR_DAY_ATTACHMENTS: path.join(DIR_USER_DATA, 'attachments'),
    DIR_FILES,
    DIR_FILES_PEOPLE: path.join(DIR_FILES, 'people'),
    get DIRS_MARKDOWN() {
      return markdownDirs()
    },
  }
}

export type NotebookRoots = ReturnType<typeof notebookPaths>

/** A single mount in the guest. No fallback to a host notebook or to the agent's own directories. */
export function ownerNotebookRoots(home: string): NotebookRoots {
  const mount = path.join(home, 'Sky-Owner')
  return notebookPaths('owner', path.join(mount, 'Sky'), path.join(mount, 'Sky-Data'))
}
