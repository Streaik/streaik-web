import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { DesktopDateTimePicker } from '@mui/x-date-pickers/DesktopDateTimePicker';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import dayjs from 'dayjs';
import { useRef } from 'react';
import type { DateTimeInputProps, ThemeEnv } from './contract';
import { MaterialScope } from './materialTheme';

const minDate = dayjs(new Date('0001-01-01T00:00:00'));
const maxDate = dayjs(new Date('9999-12-31T00:00:00'));

export default function MaterialDateTimeInput({ scheme, id, className, required, value, onValueChange,
  'aria-labelledby': labelledBy, 'aria-describedby': describedBy, 'aria-invalid': invalid }: DateTimeInputProps & ThemeEnv) {
  const anchor = useRef<HTMLDivElement>(null);
  return <MaterialScope scheme={scheme}>
    <LocalizationProvider dateAdapter={AdapterDayjs}>
      <DesktopDateTimePicker value={value ? dayjs(new Date(value)) : null} ampm={false}
        minDate={minDate} maxDate={maxDate} views={['day', 'hours', 'minutes', 'seconds']}
        format="YYYY-MM-DD HH:mm:ss" timeSteps={{ minutes: 1, seconds: 1 }}
        onChange={(next, context) => onValueChange(context.validationError ? null : next?.format('YYYY-MM-DDTHH:mm:ss.SSS') ?? '')}
        slotProps={{
          field: { clearable: true },
          textField: { id, ref: anchor, className, required, fullWidth: true, ...(invalid && { error: true }),
            slotProps: { input: { 'aria-labelledby': labelledBy, 'aria-describedby': describedBy } } },
          popper: { container: () => anchor.current?.closest('dialog') ?? anchor.current?.closest('.streaik-theme') ?? null,
            popperOptions: { strategy: 'fixed' },
            // Material stops propagation on Escape, but the native dialog also needs its default cancel suppressed.
            onKeyDownCapture: event => { if (event.key === 'Escape') event.preventDefault(); } },
        }} />
    </LocalizationProvider>
  </MaterialScope>;
}
