// Avatar: initials from a name, an image when there is a src, three sizes.
import { Avatar } from './Avatar.jsx'

export default { title: 'ui/Avatar' }

export const Sizes = () => (
  <div className="flex items-center gap-3">
    <Avatar name="Asha Bhatt" size="sm" />
    <Avatar name="Asha Bhatt" size="md" />
    <Avatar name="Asha Bhatt" size="lg" />
  </div>
)

export const Initials = () => (
  <div className="flex items-center gap-3">
    <Avatar name="Ritu Agarwal" />
    <Avatar name="Madonna" />
    <Avatar name="Dr. Sunita Rao" />
    <Avatar />
  </div>
)

export const WithImage = () => (
  <Avatar
    name="Asha Bhatt"
    size="lg"
    src="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='40' height='40'><rect width='40' height='40' fill='%230f766e'/></svg>"
  />
)
