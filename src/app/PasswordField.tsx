import { useId, useState } from 'react'
import type { ComponentProps } from 'react'
import { eyeOffPath, eyePath } from '../../shared/password-visibility'

export function PasswordField({ label, className, ...input }: Omit<ComponentProps<'input'>, 'type' | 'id'> & {
  label: string
  className?: string
}) {
  const id = useId()
  const [visible, setVisible] = useState(false)
  const action = (visible ? 'Hide ' : 'Show ') + label.toLowerCase()
  return <div className={'password-field' + (className ? ' ' + className : '')}>
    <label htmlFor={id} className={className ? 'setting-label' : undefined}>{label}</label>
    <div className="password-input">
      <input {...input} id={id} type={visible ? 'text' : 'password'} />
      <button type="button" className="icon-button" aria-label={action} title={action} aria-controls={id}
        disabled={input.disabled} onClick={() => setVisible(!visible)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={visible ? eyeOffPath : eyePath} /></svg>
      </button>
    </div>
  </div>
}
