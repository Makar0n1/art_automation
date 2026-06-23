/**
 * Input Component
 */

import React from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { cn } from '@/lib/utils';

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  helperText?: string;
  /** Show an eye button to reveal/hide the value (for password-type fields). */
  passwordToggle?: boolean;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, label, error, helperText, type = 'text', passwordToggle, ...props }, ref) => {
    const [reveal, setReveal] = React.useState(false);
    const hasToggle = passwordToggle && type === 'password';
    const effectiveType = hasToggle && reveal ? 'text' : type;

    return (
      <div className="w-full">
        {label && (
          <label className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300">
            {label}
          </label>
        )}
        <div className="relative">
          <input
            ref={ref}
            type={effectiveType}
            className={cn(
              'w-full rounded-lg border bg-white px-4 py-2.5 text-gray-900 transition-colors',
              'placeholder:text-gray-400',
              'focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20',
              'dark:border-gray-600 dark:bg-gray-800 dark:text-white',
              error
                ? 'border-red-500 focus:border-red-500 focus:ring-red-500/20'
                : 'border-gray-300',
              'disabled:cursor-not-allowed disabled:opacity-60',
              hasToggle && 'pr-11',
              className
            )}
            {...props}
          />
          {hasToggle && (
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setReveal((v) => !v)}
              aria-label={reveal ? 'Hide value' : 'Show value'}
              className="absolute inset-y-0 right-0 flex items-center justify-center pr-3 text-gray-400 transition-colors hover:text-gray-600 dark:hover:text-gray-300"
            >
              {reveal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          )}
        </div>
        {error && (
          <p className="mt-1 text-sm text-red-500">{error}</p>
        )}
        {helperText && !error && (
          <p className="mt-1 text-sm text-gray-500">{helperText}</p>
        )}
      </div>
    );
  }
);

Input.displayName = 'Input';
