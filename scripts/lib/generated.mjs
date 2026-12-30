/** The files under docs/project that the generator writes. Scripts that commit or merge them share this list. */
import { join, relative, sep } from 'node:path';

const FILES = ['DASHBOARD.md', 'ROADMAP.md', 'dashboard.html', 'backlog.html', 'metrics/backlog.csv', 'metrics/cycle-times.csv', 'metrics/snapshots.csv'];

/** Repository-relative paths with forward slashes, as git prints them. */
export const generatedFiles = (cfg) => FILES.map((f) => relative(cfg.dirs.root, join(cfg.dirs.project, f)).split(sep).join('/'));
