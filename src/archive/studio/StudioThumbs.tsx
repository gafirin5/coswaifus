import { useEffect, useState } from "react";
import { ImageIcon, TagIcon } from "../ArchiveIcons";
import {
  collectionCoverPhoto,
  photoImageUrl,
  photoSrcSet,
  photoVariantUrl,
  workCoverPhoto,
} from "../archiveApi";
import type { ArchiveCollection, ArchivePhoto, ArchiveWork } from "../archiveData";

/*
 * Studio thumbnail: prefers the generated sm WebP variant and falls back to
 * the original file if that variant is absent or fails to load.
 */
export function StudioPhotoImage({
  photo,
  alt,
  sizes = "(max-width: 560px) 100vw, 240px",
  className = "",
}: {
  photo: ArchivePhoto;
  alt: string;
  sizes?: string;
  className?: string;
}) {
  const original = photoImageUrl(photo);
  const sm = photoVariantUrl(photo, "sm");
  const preferred = sm ?? original;
  const [src, setSrc] = useState(preferred);
  const [useVariants, setUseVariants] = useState(true);

  useEffect(() => {
    setSrc(preferred);
    setUseVariants(true);
  }, [preferred]);

  const srcSet = useVariants ? photoSrcSet(photo) : undefined;

  return (
    <img
      className={className || undefined}
      src={src}
      srcSet={srcSet || undefined}
      sizes={srcSet ? sizes : undefined}
      alt={alt}
      width={photo.width || undefined}
      height={photo.height || undefined}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (sm && sm !== original && src !== original) {
          setUseVariants(false);
          setSrc(original);
          return;
        }
        if (src !== original) setSrc(original);
      }}
    />
  );
}

export function WorkCoverThumb({ work }: { work: ArchiveWork }) {
  const photo = workCoverPhoto(work);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [work.id, work.cover, photo?.id]);

  if (photo) {
    return (
      <StudioPhotoImage
        photo={photo}
        alt={`${work.title} cover`}
        sizes="64px"
        className="us-thumb-img"
      />
    );
  }
  if (work.cover && !failed) {
    return (
      <img
        className="us-thumb-img"
        src={work.cover}
        alt={`${work.title} cover`}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
      />
    );
  }
  return <ImageIcon aria-hidden="true" />;
}

export function CollectionCoverThumb({
  collection,
  works,
}: {
  collection: ArchiveCollection;
  works: ArchiveWork[];
}) {
  const photo = collectionCoverPhoto(collection, works);
  if (photo) {
    return (
      <StudioPhotoImage
        photo={photo}
        alt={`${collection.title} cover`}
        sizes="64px"
        className="us-thumb-img"
      />
    );
  }
  return <TagIcon aria-hidden="true" />;
}
