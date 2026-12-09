// Loader: the spinner, at the sizes the app uses.
import { Loader } from './Loader.jsx'

export default { title: 'ui/Loader' }

export const Sizes = () => (
  <div className="flex items-center gap-4">
    <Loader className="h-3.5 w-3.5" />
    <Loader className="h-4 w-4" />
    <Loader className="h-6 w-6" />
  </div>
)
