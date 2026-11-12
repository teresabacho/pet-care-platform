import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import Layout from './components/layout/Layout'
import ProtectedRoute from './components/ProtectedRoute'
import LoginPage from './pages/LoginPage'
import RegisterPage from './pages/RegisterPage'
import HomePage from './pages/HomePage'
import ProfilePage from './pages/ProfilePage'
import ProfileEditPage from './pages/ProfileEditPage'
import PetsPage from './pages/PetsPage'
import AddPetPage from './pages/AddPetPage'
import PetDetailPage from './pages/PetDetailPage'
import SearchPage from './pages/SearchPage'
import BookingsPage from './pages/BookingsPage'
import CaretakerPage from './pages/CaretakerPage'
import CaretakerOnboardingPage from './pages/CaretakerOnboardingPage'
import CaretakerProfileDashboard from './pages/CaretakerProfileDashboard'
import CaretakerProfileEditPage from './pages/CaretakerProfileEditPage'
import ComingSoonPage from './pages/ComingSoonPage'
import MessagesPage from './pages/MessagesPage'
import BookingCreatePage from './pages/BookingCreatePage'
import BookingTrackingPage from './pages/BookingTrackingPage'
import StubCheckoutPage from './pages/StubCheckoutPage'
import DevicesPage from './pages/DevicesPage'
import DeviceDetailPage from './pages/DeviceDetailPage'
import AddTrackerPage from './pages/AddTrackerPage'
import PhoneGuidePage from './pages/PhoneGuidePage'
import AddPhonePage from './pages/AddPhonePage'
import AdminLayout from './pages/admin/AdminLayout'
import AdminLoginPage from './pages/admin/AdminLoginPage'
import AdminInvitePage from './pages/admin/AdminInvitePage'
import AdminMapPage from './pages/admin/AdminMapPage'
import AdminDevicePage from './pages/admin/AdminDevicePage'
import AdminOthersPage from './pages/admin/AdminOthersPage'
import AdminEventsPage from './pages/admin/AdminEventsPage'
import AdminCatalogPage from './pages/admin/AdminCatalogPage'
import AdminUsersPage from './pages/admin/AdminUsersPage'
import AdminUserPage from './pages/admin/AdminUserPage'

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        {/* Admin panel ([L]): own sign-in, own layout and menu, staff session only. */}
        <Route path="/admin" element={<AdminLoginPage />} />
        <Route path="/admin/invite/:token" element={<AdminInvitePage />} />
        <Route path="/admin" element={<AdminLayout />}>
          <Route path="map" element={<AdminMapPage />} />
          <Route path="devices/:id" element={<AdminDevicePage />} />
          <Route path="others" element={<AdminOthersPage />} />
          <Route path="events" element={<AdminEventsPage />} />
          <Route path="catalog" element={<AdminCatalogPage />} />
          <Route path="users" element={<AdminUsersPage />} />
          <Route path="users/:id" element={<AdminUserPage />} />
          <Route path="*" element={<Navigate to="/admin/map" replace />} />
        </Route>
        {/* Wizard має власний WizardHeader — поза Layout, щоб не було двох хедерів */}
        <Route element={<ProtectedRoute />}>
          <Route
            path="/settings/caretaker-profile/onboarding"
            element={<CaretakerOnboardingPage />}
          />
        </Route>
        <Route element={<Layout />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/caretaker/:id" element={<CaretakerPage />} />
          <Route path="/favorites" element={<ComingSoonPage title="Уподобані виконавці" />} />
          <Route element={<ProtectedRoute />}>
            <Route path="/messages" element={<MessagesPage />} />
            <Route path="/messages/:conversationId" element={<MessagesPage />} />
          </Route>
          <Route element={<ProtectedRoute />}>
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/profile/edit" element={<ProfileEditPage />} />
            <Route path="/pets" element={<PetsPage />} />
            <Route path="/pets/new" element={<AddPetPage />} />
            <Route path="/pets/:id" element={<PetDetailPage />} />
            <Route path="/pets/:id/edit" element={<AddPetPage />} />
            <Route path="/bookings" element={<BookingsPage />} />
            <Route path="/bookings/new" element={<BookingCreatePage />} />
            <Route path="/bookings/:id/tracking" element={<BookingTrackingPage />} />
            <Route path="/payments/stub-checkout" element={<StubCheckoutPage />} />
            <Route path="/devices" element={<DevicesPage />} />
            <Route path="/devices/add" element={<AddTrackerPage />} />
            <Route path="/devices/add-phone" element={<AddPhonePage />} />
            <Route path="/devices/phone-guide" element={<PhoneGuidePage />} />
            <Route path="/devices/:id" element={<DeviceDetailPage />} />
            <Route
              path="/settings/caretaker-profile"
              element={<CaretakerProfileDashboard />}
            />
            <Route
              path="/settings/caretaker-profile/edit"
              element={<CaretakerProfileEditPage />}
            />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
