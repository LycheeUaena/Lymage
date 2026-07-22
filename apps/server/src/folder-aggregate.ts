export interface AggregateMedia {
  id: number;
  mediaType: 'image' | 'video';
}

export interface AggregateChild {
  imageCount: number;
  videoCount: number;
  mediaCount: number;
  coverMediaId: number | null;
  coverMediaType: 'image' | 'video' | null;
}

export interface FolderAggregate {
  directImageCount: number;
  directVideoCount: number;
  directMediaCount: number;
  imageCount: number;
  videoCount: number;
  mediaCount: number;
  childFolderCount: number;
  coverMediaId: number | null;
  coverMediaType: 'image' | 'video' | null;
}

export function calculateFolderAggregate(
  active: boolean,
  orderedDirectMedia: AggregateMedia[],
  orderedVisibleChildren: AggregateChild[],
): FolderAggregate {
  if (!active) {
    return {
      directImageCount: 0,
      directVideoCount: 0,
      directMediaCount: 0,
      imageCount: 0,
      videoCount: 0,
      mediaCount: 0,
      childFolderCount: 0,
      coverMediaId: null,
      coverMediaType: null,
    };
  }

  const directImages = orderedDirectMedia.filter((item) => item.mediaType === 'image');
  const directVideos = orderedDirectMedia.filter((item) => item.mediaType === 'video');
  const visibleChildren = orderedVisibleChildren.filter((child) => child.mediaCount > 0);
  const descendantImageCover = visibleChildren.find(
    (child) => child.coverMediaType === 'image' && child.coverMediaId !== null,
  );
  const descendantVideoCover = visibleChildren.find(
    (child) => child.coverMediaType === 'video' && child.coverMediaId !== null,
  );
  const cover =
    directImages[0] ??
    (descendantImageCover
      ? { id: descendantImageCover.coverMediaId, mediaType: 'image' as const }
      : undefined) ??
    directVideos[0] ??
    (descendantVideoCover
      ? { id: descendantVideoCover.coverMediaId, mediaType: 'video' as const }
      : undefined);
  const directImageCount = directImages.length;
  const directVideoCount = directVideos.length;
  const imageCount =
    directImageCount + visibleChildren.reduce((total, child) => total + child.imageCount, 0);
  const videoCount =
    directVideoCount + visibleChildren.reduce((total, child) => total + child.videoCount, 0);

  return {
    directImageCount,
    directVideoCount,
    directMediaCount: directImageCount + directVideoCount,
    imageCount,
    videoCount,
    mediaCount: imageCount + videoCount,
    childFolderCount: visibleChildren.length,
    coverMediaId: cover?.id ?? null,
    coverMediaType: cover?.mediaType ?? null,
  };
}
