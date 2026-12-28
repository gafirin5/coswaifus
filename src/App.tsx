import { Navigate, Route, Routes, useLocation } from "react-router-dom";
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
import ArchiveStudioPage from "./archive/ArchiveStudioPage";
import {
  ArchiveCharacterProfilePage,
  ArchiveCosplayerProfilePage,
  ArchiveTagProfilePage,
} from "./archive/ArchiveTaxonomyPage";
import AgeGate from "./archive/AgeGate";
import ArchiveNotFoundPage from "./archive/ArchiveNotFoundPage";
import ArchiveSeo from "./archive/ArchiveSeo";

/*
 * Legacy tunnel compatibility: old links point at `/archive` and `/archive/*`.
 * Strip the prefix and keep the rest of the path + search + hash, then hand the
 * user to the equivalent root route with a client-side <Navigate> (no reload).
 */
function LegacyArchiveRedirect() {
  const { pathname, search, hash } = useLocation();
  const stripped = pathname.replace(/^\/archive/, "");
  const target = `${stripped === "" ? "/" : stripped}${search}${hash}`;
  return <Navigate to={target} replace />;
}

export default function App() {
  return (
    <>
      <ArchiveSeo />
      <AgeGate exempt={useLocation().pathname === "/studio"} />
      <Routes>
      <Route element={<ArchiveLayout />}>
        <Route path="/" element={<ArchiveHomePage />} />
        <Route path="/collection/:slug" element={<CollectionPage />} />
        <Route path="/favorites" element={<FavoritesPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/cosplayers" element={<ArchiveCosplayersPage />} />
        <Route path="/cosplayers/:slug" element={<ArchiveCosplayerProfilePage />} />
        <Route path="/characters" element={<ArchiveCharactersPage />} />
        <Route path="/characters/:slug" element={<ArchiveCharacterProfilePage />} />
        <Route path="/tags/:slug" element={<ArchiveTagProfilePage />} />
        <Route path="/popular" element={<ArchivePopularPage />} />
        <Route path="/info" element={<ArchiveInfoPage />} />
        <Route path="/tos" element={<ArchiveTosPage />} />
        <Route path="/contact" element={<ArchiveContactPage />} />
        <Route path="/studio" element={<ArchiveStudioPage />} />
        <Route path="*" element={<ArchiveNotFoundPage />} />
      </Route>

      {/* Legacy `/archive` and `/archive/*` → matching root route. */}
      <Route path="/archive/*" element={<LegacyArchiveRedirect />} />
    </Routes>
    </>
  );
}
