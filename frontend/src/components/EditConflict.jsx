// Shown inside an edit dialog after a 409: someone saved the record first. Both versions side by side; what the user
// typed stays in the form untouched.
import { useQuery } from '@tanstack/react-query'

import { api } from '../api/client.js'
import { differences, FIELD_LABELS, readable } from '../lib/editConflict.js'
import { Button } from './ui/Button.jsx'

/**
 * @param {object} props
 * @param {string} props.resource e.g. 'leads'
 * @param {string} props.id
 * @param {Record<string, unknown>} props.mine The fields the user changed, as sent.
 * @param {(latest: Record<string, any>) => void} props.onKeepMine Save again over their version: the form keeps its text,
 *   the token moves to the latest `updatedAt`.
 * @param {(latest: Record<string, any>) => void} props.onUseTheirs Load their version into the form.
 * @param {boolean} [props.kept] The user chose to keep their changes: nothing is saved until they press Save.
 * @param {(field: string, text: string) => string} [props.describe] A page's own wording for a value (a stage's name).
 */
export function EditConflict({ resource, id, mine, onKeepMine, onUseTheirs, kept = false, describe }) {
  const { data: latest, isError } = useQuery({
    queryKey: [resource, 'conflict', id],
    queryFn: async () => (await api.get(`/${resource}/${id}`)).data.data,
    staleTime: 0,
    gcTime: 0,
  })
  const rows = latest ? differences(mine, latest) : []
  const show = (/** @type {string} */ field, /** @type {string} */ text) =>
    text === '' ? '(empty)' : (describe?.(field, text) ?? readable(field, text))
  if (kept)
    return (
      <div role="status" className="mb-4 rounded-md border border-border-strong bg-surface p-3 text-sm">
        Your changes are kept in the form. <strong>Nothing is saved until you press Save</strong>; saving then replaces
        their version of those fields.
      </div>
    )
  return (
    <div role="alert" className="mb-4 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
      <p className="font-medium">Someone else changed this record while you were editing.</p>
      <p className="mt-1">Your text is still in the form. Nothing was saved.</p>
      {isError && (
        <p className="mt-2">Their version could not be loaded. Close this dialog and open the record again.</p>
      )}
      {latest && (
        <>
          {rows.length > 0 ? (
            <table className="mt-2 w-full text-left">
              <thead>
                <tr>
                  <th className="pr-3 font-medium">Field</th>
                  <th className="pr-3 font-medium">Yours</th>
                  <th className="font-medium">Theirs</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.field}>
                    <td className="pr-3">{FIELD_LABELS[row.field] ?? row.field}</td>
                    <td className="pr-3">{show(row.field, row.mine)}</td>
                    <td>{show(row.field, row.theirs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="mt-2">They changed other fields; yours are not affected.</p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => onKeepMine(latest)}>
              Keep my changes (then press Save)
            </Button>
            <Button type="button" variant="secondary" onClick={() => onUseTheirs(latest)}>
              Use their version
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
