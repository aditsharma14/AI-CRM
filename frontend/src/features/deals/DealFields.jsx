// The deal form's fields: title, value, currency, company, contacts, owner and stage (split out of PipelinePage.jsx).
import { FormField } from '../../components/FormField.jsx'
import { ContactsField, OwnerField, RecordField } from '../../components/pickers.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { CURRENCIES } from '../../lib/constants.js'
import { idOf } from '../../pickerData.js'

export function DealFields({ register, control, errors, editing, stages }) {
  return (
    <>
      <FormField label="Title" htmlFor="deal-title" error={errors.title}>
        <input id="deal-title" className={inputClasses(errors.title)} {...register('title')} />
      </FormField>
      <FormField label="Value" htmlFor="deal-value" error={errors.value}>
        <input
          id="deal-value"
          type="number"
          step="0.01"
          className={inputClasses(errors.value)}
          {...register('value')}
        />
      </FormField>
      <FormField label="Currency" htmlFor="deal-currency">
        <select id="deal-currency" className={inputClasses(false)} {...register('currency')}>
          {CURRENCIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </FormField>
      <FormField label="Company" htmlFor="deal-company">
        <RecordField control={control} id="deal-company" label="Company" selectedLabel={editing?.companyId?.name} />
      </FormField>
      <FormField label="Contacts" htmlFor="deal-contacts">
        <ContactsField
          control={control}
          id="deal-contacts"
          names={Object.fromEntries((editing?.contactIds ?? []).map((c) => [idOf(c), c.name]))}
        />
      </FormField>
      <FormField label="Owner" htmlFor="deal-owner">
        <OwnerField control={control} id="deal-owner" />
      </FormField>
      <FormField label="Stage" htmlFor="deal-stage" error={errors.stageKey}>
        <select
          // Remount once the stages arrive, so RHF re-applies the deal's stage
          // instead of the browser defaulting to the first option.
          key={stages.length}
          id="deal-stage"
          className={inputClasses(false)}
          {...register('stageKey')}
        >
          {stages.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
      </FormField>
    </>
  )
}
