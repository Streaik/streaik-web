import type { ReactNode } from 'react';

export type CsvViewerProps = {
  /** Hide the inline download when the host offers the same file elsewhere. */
  showDownload?: boolean;
  /** Text to view and download, or the original bytes (including browser File objects). */
  source: string | Blob;
  /** An optional decoded representation of the same Blob. It is never used for download. */
  previewText?: string;
  filename?: string;
  mediaType?: string;
  translate?: (key: string) => string;
};

export type CsvTableData = {
  label: string;
  headers: readonly { id: string; content: ReactNode; sort?: 'ascending' | 'descending' }[];
  rows: readonly { id: string; cells: readonly { id: string; value: string }[] }[];
};
