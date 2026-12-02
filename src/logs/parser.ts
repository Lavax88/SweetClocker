import type { LogEntry, LogLevel } from './types';

export function parseLineToEntry(line: string): LogEntry {
  let escaped = line
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  let level: LogLevel = 'normal';
  const lowerLine = line.toLowerCase();

  if (
    lowerLine.includes('error') ||
    lowerLine.includes('failure') ||
    lowerLine.includes('aborting')
  ) {
    level = 'error';
  } else if (
    lowerLine.includes('warning') ||
    lowerLine.includes('mismatch') ||
    lowerLine.includes('drift detected')
  ) {
    level = 'warning';
  } else if (
    lowerLine.includes('success') ||
    lowerLine.includes('exact') ||
    lowerLine.includes('discovered') ||
    lowerLine.includes('ok, no drift')
  ) {
    level = 'success';
  } else if (
    lowerLine.includes('heartbeat') ||
    lowerLine.includes('started') ||
    lowerLine.includes('switching') ||
    lowerLine.includes('info')
  ) {
    level = 'info';
  }

  escaped = escaped.replace(
    /(drift detected|error|warning|success|exact)/gi,
    '<strong style="text-decoration: underline;">$1</strong>'
  );

  return {
    raw: line,
    level,
    highlightedHtml: escaped
  };
}
