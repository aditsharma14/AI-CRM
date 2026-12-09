// Badge: the four status variants (text and tint pass AA in both themes: tokens.test.js).
import { Badge } from './Badge.jsx'

export default { title: 'ui/Badge' }

export const Variants = () => (
  <div className="flex flex-wrap gap-2">
    <Badge>default</Badge>
    <Badge variant="success">success</Badge>
    <Badge variant="warning">warning</Badge>
    <Badge variant="danger">danger</Badge>
  </div>
)
