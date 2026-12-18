import { useEffect } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { recordNavigation } from './utils/appBack'
import { useAuth } from './context/AuthContext'
import Login from './components/Login'
import Calendar from './components/Calendar'
import CalendarErrorBoundary from './components/CalendarErrorBoundary'
import Dashboard from './components/Dashboard'
import BidProjectList from './components/BidProjectList'
import BidStatistics from './components/BidStatistics'
import BidOpenPage from './components/BidOpenPage'
import BidTrackingBoard from './components/BidTrackingBoard'
import BidOpeningShare from './components/BidOpeningShare'
import LampLoginPreview from './components/LampLoginPreview'
import CustomerList from './components/CustomerList'
import ContractsPage from './components/ContractsPage'
import ContractComparePage from './components/ContractCompare'
import CustomerDetail from './components/CustomerDetail'
import TripList from './components/TripList'
import VisitReportList from './components/VisitReportList'
import VisitReportDetail from './components/VisitReportDetail'
import VisitReportShare from './components/VisitReportShare'
import TripDetail from './components/TripDetail'
import TripWizard from './components/trip-wizard/TripWizard'
import TripShare from './components/TripShare'
import CustomerShare from './components/CustomerShare'
import CommandSearch from './components/CommandSearch'
import HotProjects from './components/HotProjects'
import ProjectFollowUps from './components/ProjectFollowUps'
import FilesPage from './components/FilesPage'

function NavigationTracker() {
  const location = useLocation()
  useEffect(() => {
    recordNavigation(location.pathname, location.search)
  }, [location.pathname, location.search])
  return null
}

function App() {
  const { token } = useAuth()

  return (
    <>
      <NavigationTracker />
      <Routes>
      <Route path="/preview/lamp-login" element={<LampLoginPreview />} />
      <Route path="/login" element={!token ? <Login /> : <Navigate to="/" />} />
      <Route path="/" element={token ? <Dashboard /> : <Navigate to="/login" />} />
      <Route path="/search" element={token ? <CommandSearch /> : <Navigate to="/login" />} />
      <Route path="/hotprojects" element={token ? <HotProjects /> : <Navigate to="/login" />} />
      <Route path="/followups" element={token ? <ProjectFollowUps /> : <Navigate to="/login" />} />
      <Route path="/followups/:id" element={token ? <ProjectFollowUps /> : <Navigate to="/login" />} />
      <Route path="/calendar" element={token ? <CalendarErrorBoundary><Calendar /></CalendarErrorBoundary> : <Navigate to="/login" />} />
      <Route path="/chinabidding" element={token ? <BidProjectList /> : <Navigate to="/login" />} />
      <Route path="/chinabidding/stats" element={token ? <BidStatistics /> : <Navigate to="/login" />} />
      <Route path="/chinabidding/bidopen" element={token ? <BidOpenPage /> : <Navigate to="/login" />} />
      <Route path="/chinabidding/tracking" element={token ? <BidTrackingBoard /> : <Navigate to="/login" />} />
      <Route path="/customers" element={token ? <CustomerList /> : <Navigate to="/login" />} />
      <Route path="/customers/:id" element={token ? <CustomerDetail /> : <Navigate to="/login" />} />
      <Route path="/contracts" element={token ? <ContractsPage /> : <Navigate to="/login" />} />
      <Route path="/contract-compare" element={token ? <ContractComparePage /> : <Navigate to="/login" />} />
      <Route path="/files" element={token ? <FilesPage /> : <Navigate to="/login" />} />
      <Route path="/trips" element={token ? <TripList /> : <Navigate to="/login" />} />
      {/* Literal segments before /trips/:id so "new" is never parsed as an id */}
      <Route path="/trips/new" element={token ? <TripWizard mode="create" /> : <Navigate to="/login" />} />
      <Route path="/trips/:id/edit" element={token ? <TripWizard mode="edit" /> : <Navigate to="/login" />} />
      <Route path="/visit-reports" element={token ? <VisitReportList /> : <Navigate to="/login" />} />
      <Route path="/visit-reports/:id" element={token ? <VisitReportDetail /> : <Navigate to="/login" />} />
      <Route path="/trips/:id" element={token ? <TripDetail /> : <Navigate to="/login" />} />
      {/* Public — no login required */}
      <Route path="/trip/share/:token" element={<TripShare />} />
      <Route path="/customers/share/:token" element={<CustomerShare />} />
      <Route path="/bidopen/share/:token" element={<BidOpeningShare />} />
      <Route path="/visit-reports/share/:token" element={<VisitReportShare />} />
      </Routes>
    </>
  )
}

export default App
