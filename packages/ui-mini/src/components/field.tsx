import { View, Text, Input } from '@tarojs/components';
import type { InputProps } from '@tarojs/components';
import { useId } from 'react';
import { rpxStyle } from '../rpx';
import { isMiniappWebEnv } from './focusable-button';

export interface FieldProps {
  label: string;
  value: string;
  onInput: (value: string) => void;
  placeholder?: string;
  /**
   * Taro's `Input` supports a subset of HTML input types; we expose the
   * most common ones the miniapp auth flows need.
   */
  type?: InputProps['type'];
  /** When true the input masks characters (e.g. password). */
  password?: boolean;
  disabled?: boolean;
  maxlength?: number;
  error?: string | null;
}

/**
 * Labeled text input tuned for Taro miniapp forms. Purely composes built-in
 * `<Input>` so there's no runtime cost or extra font assets.
 *
 * H5 (CH-258 §5): the label is a real `<label for>` and the error text a
 * `<span id>` referenced by `aria-describedby`, so a screen reader names the
 * field by its visible label. The native mini-program keeps `Text`.
 */
export function Field({
  label,
  value,
  onInput,
  placeholder,
  type = 'text',
  password,
  disabled,
  maxlength,
  error,
}: FieldProps) {
  const baseId = useId();
  const inputId = `${baseId}-input`;
  const errorId = `${baseId}-error`;
  const web = isMiniappWebEnv();
  const labelStyle = rpxStyle({
    display: 'block',
    fontSize: '24rpx',
    marginBottom: '8rpx',
    textTransform: 'uppercase',
    letterSpacing: '2rpx',
  });
  const errorStyle = rpxStyle({
    display: 'block',
    color: '#dc2626',
    fontSize: '24rpx',
    marginTop: '8rpx',
  });

  return (
    <View style={rpxStyle({ display: 'block', marginBottom: '24rpx' })}>
      {web ? (
        <label htmlFor={inputId} className="ui-mini-field__label" style={labelStyle}>
          {label}
        </label>
      ) : (
        <Text className="ui-mini-field__label" style={labelStyle}>
          {label}
        </Text>
      )}
      <Input
        value={value}
        type={type}
        password={password ? true : undefined}
        placeholder={placeholder}
        disabled={disabled ? true : undefined}
        maxlength={maxlength ?? 140}
        onInput={(e) => onInput(e.detail.value)}
        nativeProps={{
          id: inputId,
          'aria-describedby': error ? errorId : undefined,
        }}
        style={rpxStyle({
          width: '100%',
          padding: '20rpx 24rpx',
          fontSize: '30rpx',
          background: '#ffffff',
          border: error ? '1rpx solid #ef4444' : '1rpx solid #e5e7eb',
          borderRadius: '12rpx',
          boxSizing: 'border-box',
        })}
      />
      {error ? (
        web ? (
          <span id={errorId} style={errorStyle}>
            {error}
          </span>
        ) : (
          <Text style={errorStyle}>{error}</Text>
        )
      ) : null}
    </View>
  );
}
