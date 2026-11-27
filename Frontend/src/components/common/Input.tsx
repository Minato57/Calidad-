// =================================================================
// Input reutilizable con label y mensaje de error
// =================================================================
import { InputHTMLAttributes, forwardRef, useId } from 'react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
    label?: string;
    error?: string;
    icono?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
    ({ label, error, icono, id, className = '', ...props }, ref) => {
        const generatedId = useId();
        const inputId = id ?? generatedId;
        const errorId = `${inputId}-error`;
        const tieneError = !!error;
        const borderClass = tieneError ? 'border-danger' : 'border-gray-200 focus:border-sky-main';

        return (
            <div className="w-full">
                {label && (
                    <label htmlFor={inputId} className="block text-xs font-semibold text-ink-soft mb-2">
                        {label}
                    </label>
                )}
                <div className="relative">
                    {icono && (
                        <span aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-mute pointer-events-none">
                            {icono}
                        </span>
                    )}
                    <input
                        ref={ref}
                        id={inputId}
                        aria-invalid={tieneError || undefined}
                        aria-describedby={tieneError ? errorId : undefined}
                        className={`
                            w-full px-4 py-3 text-sm bg-white rounded-lg border outline-none transition-colors
                            ${icono ? 'pl-10' : ''}
                            ${borderClass}
                            placeholder:text-mute-soft
                            ${className}
                        `}
                        {...props}
                    />
                </div>
                {tieneError && (
                    <p id={errorId} role="alert" className="mt-1.5 text-xs text-danger font-medium">{error}</p>
                )}
            </div>
        );
    },
);

Input.displayName = 'Input';