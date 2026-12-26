import { Route, Routes } from "react-router-dom";
import SiteLayout from "./components/SiteLayout";
import EmbedPage from "./pages/EmbedPage";
import LandingPage from "./pages/LandingPage";
import NotFoundPage from "./pages/NotFoundPage";
import WatchPage from "./pages/WatchPage";
import AdminLayout, { RequireAuth } from "./admin/AdminLayout";
import AdminLoginPage from "./admin/LoginPage";
import AnalyticsPage from "./admin/AnalyticsPage";
import CommentsPage from "./admin/CommentsPage";
import DashboardPage from "./admin/DashboardPage";
import SettingsPage from "./admin/SettingsPage";
import UsersPage from "./admin/UsersPage";
import VideoEditorPage from "./admin/VideoEditorPage";
import VideosPage from "./admin/VideosPage";
import ArchiveLayout from "./archive/ArchiveLayout";
import ArchiveHomePage from "./archive/ArchiveHomePage";
import CollectionPage from "./archive/CollectionPage";
import FavoritesPage from "./archive/FavoritesPage";
import LoginPage from "./archive/LoginPage";
import {
  ArchiveCharactersPage,
  ArchiveCosplayersPage,
  ArchivePopularPage,
} from "./archive/ArchiveDirectoryPages";
import {
  ArchiveContactPage,
  ArchiveInfoPage,
  ArchiveTosPage,
} from "./archive/ArchiveInfoPage";

export default function App() {
  return (
    <Routes>
      <Route element={<SiteLayout />}>
        <Route path="/" element={<LandingPage />} />
        <Route path="/d/:id" element={<WatchPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
      <Route path="/e/:id" element={<EmbedPage />} />

      <Route path="/archive" element={<ArchiveLayout />}>
        <Route index element={<ArchiveHomePage />} />
        <Route path="collection/:slug" element={<CollectionPage />} />
        <Route path="favorites" element={<FavoritesPage />} />
        <Route path="login" element={<LoginPage />} />
        <Route path="cosplayers" element={<ArchiveCosplayersPage />} />
        <Route path="characters" element={<ArchiveCharactersPage />} />
        <Route path="popular" element={<ArchivePopularPage />} />
        <Route path="info" element={<ArchiveInfoPage />} />
        <Route path="tos" element={<ArchiveTosPage />} />
        <Route path="contact" element={<ArchiveContactPage />} />
      </Route>

      <Route path="/admin/login" element={<AdminLoginPage />} />
      <Route
        path="/admin"
        element={
          <RequireAuth>
            <AdminLayout />
          </RequireAuth>
        }
      >
        <Route index element={<DashboardPage />} />
        <Route path="videos" element={<VideosPage />} />
        <Route path="videos/new" element={<VideoEditorPage />} />
        <Route path="videos/:id" element={<VideoEditorPage />} />
        <Route path="users" element={<UsersPage />} />
        <Route path="comments" element={<CommentsPage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>
    </Routes>
  );
}
