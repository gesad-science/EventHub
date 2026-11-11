import { RouterProvider } from "react-router"
import { AppProviders } from "./providers"
import { router } from "./router/routes"

export default function App() {
  return (
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>
  )
}
