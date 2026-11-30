export const csvFence = 'csv';

export const csvInstructions = {
  instructions: [
    `Put the CSV in a fenced code block labeled ${csvFence} so the chat can display it as a table.`,
    'Use commas as separators, a header row first, and the same number of fields in every row.',
    'Wrap fields that contain commas, double quotes, or line breaks in double quotes. Escape a double quote inside a field by doubling it.',
    'Keep descriptions or commentary outside the code block.',
  ],
  example: [
    '```' + csvFence,
    'Name,City,Note',
    'Mila,Zwolle,"Prefers tea, not coffee"',
    'Yusuf,Leiden,"Said ""hello"""',
    '```',
  ].join('\n'),
};
