import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from '@/components/ui/pagination';
import { cn } from '@/lib/utils';
import BoardItem from './BoardItem';
import { boardListClassName } from './BoardRow';

const PAGE_SIZE = 10;
const WINDOW = 5;

function BoardList({ postList, handleDeleteSelect }) {
  const { t } = useTranslation();
  const [chosenPage, setPage] = useState(1);
  const totalCount = Math.max(1, Math.ceil(postList.length / PAGE_SIZE));
  const page = Math.min(chosenPage, totalCount);

  const handlePageChange = (event, targetPage) => {
    event.preventDefault();
    if (targetPage >= 1 && targetPage <= totalCount) setPage(targetPage);
  };

  const firstPage = Math.max(1, Math.min(page - Math.floor(WINDOW / 2), totalCount - WINDOW + 1));
  const pages = Array.from({ length: Math.min(WINDOW, totalCount - firstPage + 1) }, (_, index) => firstPage + index);

  return (
    <div className="w-full">
      <ul className={boardListClassName('list')} aria-label={t('list.widgets')}>
        {postList.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(item => (
          <BoardItem data={item} key={item.id} handleDeleteSelect={handleDeleteSelect} />
        ))}
      </ul>
      {totalCount > 1 && (
        <div className="mt-6 flex justify-center">
          <Pagination>
            <PaginationContent>
              <PaginationItem>
                <PaginationPrevious
                  href="#"
                  text=""
                  aria-disabled={page <= 1}
                  className={cn(page <= 1 && 'pointer-events-none opacity-50')}
                  onClick={event => handlePageChange(event, page - 1)}
                />
              </PaginationItem>
              {pages.map(targetPage => (
                <PaginationItem key={targetPage}>
                  <PaginationLink
                    href="#"
                    isActive={targetPage === page}
                    onClick={event => handlePageChange(event, targetPage)}
                  >
                    {targetPage}
                  </PaginationLink>
                </PaginationItem>
              ))}
              <PaginationItem>
                <PaginationNext
                  href="#"
                  text=""
                  aria-disabled={page >= totalCount}
                  className={cn(page >= totalCount && 'pointer-events-none opacity-50')}
                  onClick={event => handlePageChange(event, page + 1)}
                />
              </PaginationItem>
            </PaginationContent>
          </Pagination>
        </div>
      )}
    </div>
  );
}

export default BoardList;
